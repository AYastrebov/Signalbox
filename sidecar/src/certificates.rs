//! What the certificates shoes serves look like from outside (spec 36, stage
//! 1): until when each is valid, and why the last renewal failed. shoes says
//! neither over its controller.
//!
//! The hub reads certificates, never keys. An ACME source keeps both in one
//! file (`state.json`): the certificate and the retry time are taken from it
//! and the rest is dropped. No error here quotes what was read.

use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rustls::pki_types::CertificateDer;
use rustls::pki_types::pem::PemObject;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::broadcast;
use tokio::sync::broadcast::error::RecvError;
use x509_parser::extensions::GeneralName;
use x509_parser::x509::X509Name;

use crate::accounts::now_secs;
use crate::db::Db;
use crate::panel_config::pipeline::Pipeline;
use crate::service::Hub;
use crate::service::entries::{self, EntryRow, Source};
use crate::supervisor::{FailedRenewal, OutputEvent, Supervisor, SupervisorEvent};

/// The most shoes reads of a PEM file (`certificates/mod.rs`).
const MAX_BYTES: u64 = 1024 * 1024;
const DAY: i64 = 86_400;
/// A certificate with less than this left is `soon`, unless a quarter of its
/// lifetime is less still.
const SOON: i64 = 14 * DAY;
/// How often to look while all is well, and while something isn't.
const EVERY: Duration = Duration::from_secs(3600);
const EVERY_IN_TROUBLE: Duration = Duration::from_secs(60);
/// shoes repeats what is wrong with a file source every minute, so an older
/// line is about something that's over.
const FILES_FAILURE_AGE: i64 = 90;
/// What shoes says of a file outside its dates. The state says that already.
const NOT_VALID: &str = "certificate is not currently valid";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CertificateState {
    Ok,
    /// Less than 14 days left, or less than a quarter of its lifetime if
    /// that's shorter. With ACME, its renewal is late then.
    Soon,
    Expired,
    NotYet,
    /// ACME, and no certificate issued yet.
    Waiting,
    /// No file there.
    Missing,
    /// The file can't be opened.
    Unreadable,
    /// Not a certificate.
    Invalid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CertificateKind {
    /// A `certificate_source` of type `files`.
    Files,
    /// A `certificate_source` of type `acme`.
    Acme,
    /// A `pem` entry that a listener names.
    Pem,
    /// A file a listener names by path.
    Path,
    /// Text in the listener itself.
    Inline,
}

/// An entry in `GET entries`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct CertificateEntry {
    pub source: Source,
    /// The panel's id, for `source: panel`.
    #[schema(required = true)]
    pub id: Option<u32>,
    pub index: u32,
    #[schema(required = true)]
    pub name: Option<String>,
}

impl CertificateEntry {
    fn of(row: &EntryRow, name: Option<String>) -> CertificateEntry {
        CertificateEntry {
            source: row.source,
            id: row.id,
            index: row.index,
            name,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct CertificateFailure {
    /// When shoes said so, in Unix seconds.
    pub at: i64,
    /// shoes' words.
    pub reason: String,
}

/// One certificate shoes serves, or keeps ready to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct Certificate {
    pub kind: CertificateKind,
    pub state: CertificateState,
    /// Its own entry: the certificate source or PEM. `null` when a listener
    /// holds it.
    #[schema(required = true)]
    pub entry: Option<CertificateEntry>,
    /// The certificate file, as the config has it.
    #[schema(required = true)]
    pub path: Option<String>,
    /// The DNS names and addresses it is for; what it should be for while
    /// ACME has issued none.
    pub names: Vec<String>,
    #[schema(required = true)]
    pub issuer: Option<String>,
    pub self_signed: bool,
    /// Unix seconds, the latest start and earliest end over the whole chain,
    /// as shoes takes them.
    #[schema(required = true)]
    pub not_before: Option<i64>,
    #[schema(required = true)]
    pub not_after: Option<i64>,
    /// ACME: when shoes renews it at the latest.
    #[schema(required = true)]
    pub renews_at: Option<i64>,
    /// The last renewal that failed, until a newer certificate is there.
    #[schema(required = true)]
    pub failure: Option<CertificateFailure>,
    /// ACME: when shoes tries again, if it's waiting to.
    #[schema(required = true)]
    pub retry_at: Option<i64>,
    /// The listeners that use it.
    pub listeners: Vec<CertificateEntry>,
}

#[derive(Debug, Clone, Serialize, utoipa::ToSchema)]
pub struct CertificateList {
    pub certificates: Vec<Certificate>,
}

/// The certificate to worry about first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct WorstCertificate {
    /// The first name it is for, else its entry's name or its file.
    #[schema(required = true)]
    pub name: Option<String>,
    pub kind: CertificateKind,
    pub state: CertificateState,
    #[schema(required = true)]
    pub not_after: Option<i64>,
    /// Why the last renewal failed, in shoes' words. `null` for a read-only
    /// token.
    #[schema(required = true)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct CertificateSummary {
    pub expired: usize,
    pub soon: usize,
    #[schema(required = true)]
    pub worst: Option<WorstCertificate>,
}

/// What a PEM chain says about itself.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Chain {
    not_before: i64,
    not_after: i64,
    names: Vec<String>,
    issuer: Option<String>,
    self_signed: bool,
    digest: [u8; 32],
}

/// Reads a PEM chain as shoes does, keys and other text in it skipped.
fn read_chain(pem: &[u8]) -> Option<Chain> {
    let certs: Vec<CertificateDer<'_>> = CertificateDer::pem_slice_iter(pem)
        .collect::<Result<_, _>>()
        .ok()?;
    let mut chain: Option<Chain> = None;
    for der in &certs {
        let (rest, cert) = x509_parser::parse_x509_certificate(der).ok()?;
        if !rest.is_empty() {
            return None;
        }
        let from = cert.validity().not_before.timestamp();
        let to = cert.validity().not_after.timestamp();
        match &mut chain {
            Some(chain) => {
                chain.not_before = chain.not_before.max(from);
                chain.not_after = chain.not_after.min(to);
            }
            None => {
                chain = Some(Chain {
                    not_before: from,
                    not_after: to,
                    names: names(&cert),
                    issuer: called(cert.issuer()),
                    self_signed: cert.issuer() == cert.subject(),
                    digest: Sha256::digest(der).into(),
                });
            }
        }
    }
    chain
}

fn names(cert: &x509_parser::certificate::X509Certificate<'_>) -> Vec<String> {
    let san = cert.subject_alternative_name().ok().flatten();
    let names: Vec<String> = san
        .iter()
        .flat_map(|san| &san.value.general_names)
        .filter_map(|name| match name {
            GeneralName::DNSName(name) => Some((*name).to_owned()),
            GeneralName::IPAddress(b) => <[u8; 4]>::try_from(*b)
                .map(std::net::IpAddr::from)
                .or_else(|_| <[u8; 16]>::try_from(*b).map(std::net::IpAddr::from))
                .ok()
                .map(|ip| ip.to_string()),
            _ => None,
        })
        .collect();
    if names.is_empty() {
        let subject = cert.subject();
        let name = subject.iter_common_name().next();
        return name
            .and_then(|n| n.as_str().ok())
            .map(|n| vec![n.to_owned()])
            .unwrap_or_default();
    }
    names
}

/// `Let's Encrypt R11`, or whichever of the two there is.
fn called(name: &X509Name<'_>) -> Option<String> {
    let organization = name.iter_organization().next();
    let organization = organization.and_then(|n| n.as_str().ok());
    let common = name.iter_common_name().next().and_then(|n| n.as_str().ok());
    match (organization, common) {
        (Some(o), Some(c)) if !c.contains(o) => Some(format!("{o} {c}")),
        (o, c) => c.or(o).map(str::to_owned),
    }
}

fn judge(not_before: i64, not_after: i64, now: i64) -> CertificateState {
    let lifetime = not_after.saturating_sub(not_before);
    if now >= not_after {
        CertificateState::Expired
    } else if now < not_before {
        CertificateState::NotYet
    } else if not_after - now < SOON.min(lifetime / 4) {
        CertificateState::Soon
    } else {
        CertificateState::Ok
    }
}

/// Where a certificate is read from.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Place {
    File(String),
    Text(String),
    /// An ACME source's `state_dir`.
    Acme(String),
}

/// A certificate the config names, before it is read.
#[derive(Debug, Clone)]
struct Found {
    certificate: Certificate,
    place: Place,
    /// The key files it is used with, as shoes writes them in an error.
    keys: Vec<String>,
}

/// What of `state.json` the hub takes. Everything else in it, the keys among
/// it, isn't even parsed into a value.
#[derive(Deserialize)]
struct AcmeState {
    certificate: Option<String>,
    #[serde(default)]
    retry_at: i64,
    #[serde(default)]
    ari_renew_at: i64,
}

enum Content {
    Text(String),
    Failed(CertificateState),
}

fn read_file(path: &Path) -> Content {
    let failed = |e: std::io::Error| {
        Content::Failed(match e.kind() {
            std::io::ErrorKind::NotFound => CertificateState::Missing,
            _ => CertificateState::Unreadable,
        })
    };
    // Asked first: opening a FIFO waits for whoever writes to it.
    match std::fs::metadata(path) {
        Ok(m) if !m.is_file() => return Content::Failed(CertificateState::Unreadable),
        Ok(_) => {}
        Err(e) => return failed(e),
    }
    let mut bytes = Vec::new();
    let read =
        std::fs::File::open(path).and_then(|file| file.take(MAX_BYTES + 1).read_to_end(&mut bytes));
    if let Err(e) = read {
        return failed(e);
    }
    match String::from_utf8(bytes) {
        Ok(text) if text.len() as u64 <= MAX_BYTES => Content::Text(text),
        _ => Content::Failed(CertificateState::Invalid),
    }
}

impl Found {
    /// Reads and judges it. Answers with the digest of what it read.
    fn read(&mut self, config_dir: &Path, now: i64) -> Option<[u8; 32]> {
        let c = &mut self.certificate;
        let pem = match &self.place {
            Place::Text(text) => Content::Text(text.clone()),
            Place::File(path) => read_file(&config_dir.join(path)),
            Place::Acme(dir) => match read_file(&config_dir.join(dir).join("state.json")) {
                Content::Failed(CertificateState::Missing) => {
                    Content::Failed(CertificateState::Waiting)
                }
                Content::Failed(state) => Content::Failed(state),
                Content::Text(text) => match serde_json::from_str::<AcmeState>(&text) {
                    Err(_) => Content::Failed(CertificateState::Invalid),
                    Ok(state) => {
                        c.retry_at = (state.retry_at > now).then_some(state.retry_at);
                        c.renews_at = (state.ari_renew_at > 0).then_some(state.ari_renew_at);
                        match state.certificate {
                            Some(pem) => Content::Text(pem),
                            None => Content::Failed(CertificateState::Waiting),
                        }
                    }
                },
            },
        };
        let chain = match pem {
            Content::Text(pem) => read_chain(pem.as_bytes()),
            Content::Failed(state) => {
                c.state = state;
                return None;
            }
        };
        let Some(chain) = chain else {
            c.state = CertificateState::Invalid;
            return None;
        };
        c.state = judge(chain.not_before, chain.not_after, now);
        c.not_before = Some(chain.not_before);
        c.not_after = Some(chain.not_after);
        c.names = chain.names;
        c.issuer = chain.issuer;
        c.self_signed = chain.self_signed;
        if c.kind == CertificateKind::Acme {
            // `renewal_time` in shoes' certificates/acme.rs; the CA may ask
            // for it earlier.
            let third = ((chain.not_after - chain.not_before) / 3).max(60);
            let latest = chain.not_after - third;
            c.renews_at = Some(c.renews_at.map_or(latest, |asked| asked.min(latest)));
        }
        Some(chain.digest)
    }

    /// What shoes last said about it, out of what it said about any.
    fn failure<'a>(
        &self,
        said: &'a BTreeMap<String, FailedRenewal>,
        now: i64,
    ) -> Option<&'a FailedRenewal> {
        let c = &self.certificate;
        if c.kind == CertificateKind::Acme {
            return said.get(c.entry.as_ref()?.name.as_ref()?);
        }
        // A source shoes made itself for a path is called `@files-<n>`, and n
        // moves; its message names the files.
        let named = |f: &&FailedRenewal| {
            let mut files = c.path.iter().chain(&self.keys);
            files.any(|path| f.reason.contains(&format!("'{}'", as_logged(path))))
        };
        let own = c.entry.as_ref().and_then(|e| e.name.as_ref());
        let own = own.filter(|_| c.kind == CertificateKind::Files);
        own.and_then(|name| said.get(name))
            .or_else(|| said.values().find(named))
            .filter(|f| now - f.at < FILES_FAILURE_AGE && !f.reason.ends_with(NOT_VALID))
    }
}

/// shoes writes `?` for anything but printable ASCII in its log.
fn as_logged(text: &str) -> String {
    let plain = |c: char| c.is_ascii_graphic() || c == ' ';
    text.chars()
        .map(|c| if plain(c) { c } else { '?' })
        .collect()
}

/// `is_pem_file_path` in shoes' config/pem.rs.
fn is_path(value: &str) -> bool {
    !value.trim_start().starts_with("-----BEGIN")
        && (value.contains(['/', '\\'])
            || [".pem", ".crt", ".key"]
                .iter()
                .any(|end| value.ends_with(end)))
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

/// The certificates a server entry names: each object with a
/// `certificate_source`, or a `cert` and `key`. Where shoes looks (`visit` in
/// certificates/mod.rs); a client's certificate elsewhere isn't one of these.
fn identities(entry: &Value) -> Vec<&Value> {
    let mut out: Vec<&Value> = entry.get("quic_settings").into_iter().collect();
    in_protocol(entry.get("protocol"), &mut out, 0);
    out
}

fn in_protocol<'a>(protocol: Option<&'a Value>, out: &mut Vec<&'a Value>, depth: u8) {
    let Some(protocol) = protocol.filter(|_| depth < 32) else {
        return;
    };
    let targets = |keys: &[&str]| -> Vec<&'a Value> {
        let maps = keys.iter().filter_map(|k| protocol.get(*k)?.as_object());
        maps.flat_map(|m| m.values()).collect()
    };
    match text(protocol, "type") {
        Some("tls") => {
            let mut tls = targets(&["tls_targets", "sni_targets", "targets"]);
            let default = ["default_tls_target", "default_target"];
            tls.extend(default.iter().filter_map(|k| protocol.get(*k)));
            for target in tls {
                out.push(target);
                in_protocol(target.get("protocol"), out, depth + 1);
            }
            for target in targets(&["shadowtls_targets", "reality_targets"]) {
                in_protocol(target.get("protocol"), out, depth + 1);
            }
        }
        Some("websocket" | "ws") => {
            let one_or_some = protocol.get("targets").or_else(|| protocol.get("target"));
            let some = one_or_some.and_then(Value::as_array);
            let one = one_or_some.filter(|v| v.is_object());
            for target in some.into_iter().flatten().chain(one) {
                in_protocol(target.get("protocol"), out, depth + 1);
            }
        }
        _ => in_protocol(protocol.get("protocol"), out, depth + 1),
    }
}

/// Every certificate the rows name: the sources, used or not, as shoes checks
/// those too, then what listeners name some other way. A row that's turned
/// off isn't in shoes' config.
fn find(rows: &[EntryRow]) -> Vec<Found> {
    let on = || rows.iter().filter(|r| r.enabled != Some(false));
    let pems: HashMap<&str, &EntryRow> = on()
        .filter(|r| r.kind == "pem")
        .filter_map(|r| Some((text(&r.entry, "pem")?, r)))
        .collect();
    let mut out: Vec<Found> = Vec::new();
    for row in on().filter(|r| r.kind == "certificate_source") {
        let name = text(&row.entry, "certificate_source").map(str::to_owned);
        let (kind, place) = match text(&row.entry, "type") {
            Some("acme") => (CertificateKind::Acme, {
                Place::Acme(text(&row.entry, "state_dir").unwrap_or_default().to_owned())
            }),
            _ => (CertificateKind::Files, {
                Place::File(text(&row.entry, "cert").unwrap_or_default().to_owned())
            }),
        };
        let mut found = Found::new(kind, place, Some(CertificateEntry::of(row, name)));
        found.keys = text(&row.entry, "key")
            .map(str::to_owned)
            .into_iter()
            .collect();
        if let Some(domains) = row.entry.get("domains").and_then(Value::as_array) {
            let domains = domains.iter().filter_map(Value::as_str);
            found.certificate.names = domains.map(str::to_owned).collect();
        }
        out.push(found);
    }
    for row in on().filter(|r| r.kind == "server") {
        let listener = CertificateEntry::of(row, row.name.clone());
        for at in identities(&row.entry) {
            let found = match text(at, "certificate_source") {
                Some(source) => out.iter_mut().find(|f| {
                    let entry = f.certificate.entry.as_ref();
                    f.certificate.kind != CertificateKind::Pem
                        && entry.and_then(|e| e.name.as_deref()) == Some(source)
                }),
                None => {
                    let Some(cert) = text(at, "cert") else {
                        continue;
                    };
                    let pem = |name: &str| pems.get(name).copied();
                    let key = text(at, "key").unwrap_or_default();
                    let key = match pem(key) {
                        Some(row) => text(&row.entry, "path"),
                        None => Some(key).filter(|k| is_path(k)),
                    };
                    let new = named(cert, pem(cert));
                    let i = match out.iter().position(|f| f.same(&new)) {
                        Some(i) => i,
                        None => {
                            out.push(new);
                            out.len() - 1
                        }
                    };
                    let found = &mut out[i];
                    found.keys.extend(key.map(str::to_owned));
                    Some(found)
                }
            };
            if let Some(found) = found
                && !found.certificate.listeners.contains(&listener)
            {
                found.certificate.listeners.push(listener.clone());
            }
        }
    }
    out
}

/// What a `cert` of a listener is: a PEM entry's name, a path or the text.
fn named(cert: &str, pem: Option<&EntryRow>) -> Found {
    let file = |path: &str| Place::File(path.to_owned());
    match pem {
        Some(row) => {
            let place = match text(&row.entry, "path") {
                Some(path) => file(path),
                None => Place::Text(text(&row.entry, "data").unwrap_or_default().to_owned()),
            };
            let name = text(&row.entry, "pem").map(str::to_owned);
            Found::new(
                CertificateKind::Pem,
                place,
                Some(CertificateEntry::of(row, name)),
            )
        }
        None if is_path(cert) => Found::new(CertificateKind::Path, file(cert), None),
        None => Found::new(CertificateKind::Inline, Place::Text(cert.to_owned()), None),
    }
}

impl Found {
    fn new(kind: CertificateKind, place: Place, entry: Option<CertificateEntry>) -> Found {
        // A path is one line; anything else in its place isn't repeated.
        let path = match &place {
            Place::File(path) if !path.contains(['\r', '\n']) => Some(path.clone()),
            _ => None,
        };
        Found {
            certificate: Certificate {
                kind,
                state: CertificateState::Invalid,
                entry,
                path,
                names: Vec::new(),
                issuer: None,
                self_signed: false,
                not_before: None,
                not_after: None,
                renews_at: None,
                failure: None,
                retry_at: None,
                listeners: Vec::new(),
            },
            place,
            keys: Vec::new(),
        }
    }

    fn same(&self, other: &Found) -> bool {
        self.certificate.kind == other.certificate.kind
            && self.certificate.entry == other.certificate.entry
            && self.place == other.place
    }
}

/// Those of `after` that are outside their dates and that the change from
/// `before` is about: it adds or changes the certificate's entry, or a
/// listener that uses it. shoes takes them and refuses the handshakes.
pub async fn out_of_date(
    before: &[EntryRow],
    after: &[EntryRow],
    config_dir: &Path,
) -> anyhow::Result<Vec<Certificate>> {
    let on = |r: &&EntryRow| r.enabled != Some(false);
    let changed: Vec<(Source, u32)> = after
        .iter()
        .filter(on)
        .filter(|r| !before.iter().filter(on).any(|b| b.entry == r.entry))
        .map(|r| (r.source, r.index))
        .collect();
    let mut found = find(after);
    found.retain(|f| {
        let c = &f.certificate;
        let mut entries = c.entry.iter().chain(&c.listeners);
        entries.any(|e| changed.contains(&(e.source, e.index)))
    });
    let dir = config_dir.to_owned();
    let found = tokio::task::spawn_blocking(move || {
        let now = now_secs();
        for f in &mut found {
            f.read(&dir, now);
        }
        found
    })
    .await?;
    Ok(found
        .into_iter()
        .map(|f| f.certificate)
        .filter(|c| {
            matches!(
                c.state,
                CertificateState::Expired | CertificateState::NotYet
            )
        })
        .collect())
}

fn summarize(list: &[Certificate]) -> CertificateSummary {
    let count = |state| list.iter().filter(|c| c.state == state).count();
    let worst = list
        .iter()
        .filter(|c| matches!(c.state, CertificateState::Expired | CertificateState::Soon))
        .min_by_key(|c| {
            let expired = c.state == CertificateState::Expired;
            (!expired, c.not_after)
        });
    CertificateSummary {
        expired: count(CertificateState::Expired),
        soon: count(CertificateState::Soon),
        worst: worst.map(|c| WorstCertificate {
            name: c
                .names
                .first()
                .or_else(|| c.entry.as_ref()?.name.as_ref())
                .or(c.path.as_ref())
                .cloned(),
            kind: c.kind,
            state: c.state,
            not_after: c.not_after,
            reason: c.failure.as_ref().map(|f| f.reason.clone()),
        }),
    }
}

/// An ACME source's certificate at the last look, and when that one was first
/// seen if another was there before.
#[derive(Clone, Copy, PartialEq)]
struct Seen {
    digest: Option<[u8; 32]>,
    since: Option<i64>,
}

struct Inner {
    config_dir: PathBuf,
    last: Mutex<Option<CertificateSummary>>,
    /// By source name. Held through a look, so two never cross.
    seen: tokio::sync::Mutex<HashMap<String, Seen>>,
}

/// The certificates as last looked at; clones share it.
#[derive(Clone)]
pub struct Certificates {
    inner: Arc<Inner>,
}

impl Certificates {
    pub fn new(config_dir: PathBuf) -> Certificates {
        Certificates {
            inner: Arc::new(Inner {
                config_dir,
                last: Mutex::default(),
                seen: Default::default(),
            }),
        }
    }

    /// From memory; `None` before the first look.
    pub fn summary(&self) -> Option<CertificateSummary> {
        lock(&self.inner.last).clone()
    }

    /// Reads every certificate now.
    pub async fn look(
        &self,
        hub: Hub<'_>,
        supervisor: &Supervisor,
    ) -> anyhow::Result<CertificateList> {
        let mut seen = self.inner.seen.lock().await;
        let mut found = find(&entries::list(hub).await?.rows);
        let dir = self.inner.config_dir.clone();
        let now = now_secs();
        let (found, digests) = tokio::task::spawn_blocking(move || {
            let digests: Vec<_> = found.iter_mut().map(|f| f.read(&dir, now)).collect();
            (found, digests)
        })
        .await?;
        let said = supervisor.failed_renewals();
        let certificates = judge_renewals(found, &digests, &mut seen, &said, now);
        *lock(&self.inner.last) = Some(summarize(&certificates));
        Ok(CertificateList { certificates })
    }
}

/// Adds what shoes said about each, unless a newer certificate came since.
fn judge_renewals(
    found: Vec<Found>,
    digests: &[Option<[u8; 32]>],
    seen: &mut HashMap<String, Seen>,
    said: &BTreeMap<String, FailedRenewal>,
    now: i64,
) -> Vec<Certificate> {
    let before = std::mem::take(seen);
    let mut out = Vec::with_capacity(found.len());
    for (f, digest) in found.into_iter().zip(digests.iter().copied()) {
        let mut failure = f.failure(said, now).cloned();
        let mut c = f.certificate;
        let name = c.entry.as_ref().and_then(|e| e.name.clone());
        if let Some(name) = name.filter(|_| c.kind == CertificateKind::Acme) {
            let since = match before.get(&name) {
                Some(was) if was.digest == digest => was.since,
                Some(_) => Some(now),
                None => None,
            };
            seen.insert(name, Seen { digest, since });
            failure = failure.filter(|f| since.is_none_or(|since| f.at > since));
            let next = failure.as_ref().and_then(|f| Some(f.at + f.retry_in?));
            c.retry_at = c.retry_at.or(next.filter(|at| *at > now));
        }
        c.failure = failure.map(|f| CertificateFailure {
            at: f.at,
            reason: f.reason,
        });
        out.push(c);
    }
    out
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Looks at start, after each change of the config, when shoes says a renewal
/// failed, and every hour (every minute while something is wrong, so a
/// renewed certificate shows soon).
pub async fn keep(
    certificates: Certificates,
    db: Db,
    pipeline: Pipeline,
    controller_secret: String,
    supervisor: Supervisor,
) {
    let mut runs = pipeline.runs_done();
    let mut events = supervisor.subscribe();
    let mut failing = false;
    loop {
        let hub = Hub {
            db: &db,
            pipeline: &pipeline,
            controller_secret: &controller_secret,
        };
        let looked = certificates.look(hub, &supervisor).await;
        let wait = match &looked {
            Ok(list) if list.certificates.iter().all(fine) => EVERY,
            _ => EVERY_IN_TROUBLE,
        };
        if let Err(e) = &looked
            && !failing
        {
            eprintln!("looking at the certificates: {e:#}");
        }
        failing = looked.is_err();
        tokio::select! {
            done = runs.changed() => if done.is_err() { return },
            _ = renewal_failed(&mut events) => {}
            _ = tokio::time::sleep(wait) => {}
        }
    }
}

fn fine(c: &Certificate) -> bool {
    c.state == CertificateState::Ok && c.failure.is_none()
}

async fn renewal_failed(events: &mut broadcast::Receiver<SupervisorEvent>) {
    loop {
        match events.recv().await {
            Ok(SupervisorEvent::Output(OutputEvent::RenewalFailed { .. })) => return,
            Ok(_) | Err(RecvError::Lagged(_)) => {}
            Err(RecvError::Closed) => std::future::pending().await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rcgen::{CertificateParams, DnType, Issuer, KeyPair, date_time_ymd};
    use serde_json::json;

    /// 2026-01-01.
    const START: i64 = 1_767_225_600;

    fn params(names: &[&str], from: i64, days: i64) -> CertificateParams {
        let names: Vec<String> = names.iter().map(|n| n.to_string()).collect();
        let mut p = CertificateParams::new(names).unwrap();
        let at = |secs: i64| date_time_ymd(1970, 1, 1) + Duration::from_secs(secs as u64);
        p.not_before = at(from);
        p.not_after = at(from + days * DAY);
        p
    }

    /// A certificate and its key, as PEM.
    fn certificate(names: &[&str], days: i64) -> (String, String) {
        let key = KeyPair::generate().unwrap();
        let cert = params(names, START, days).self_signed(&key).unwrap();
        (cert.pem(), key.serialize_pem())
    }

    fn row(kind: &str, entry: Value) -> EntryRow {
        EntryRow {
            id: None,
            source: Source::Custom,
            index: 0,
            kind: kind.to_owned(),
            protocol_type: None,
            name: text(&entry, "name").map(str::to_owned),
            enabled: None,
            note: None,
            users: None,
            user_ports: None,
            entry,
        }
    }

    fn tls(name: &str, target: Value) -> EntryRow {
        let mut target = target;
        target["protocol"] = json!({ "type": "socks" });
        let protocol = json!({ "type": "tls", "tls_targets": { "a.example": target } });
        row("server", json!({ "name": name, "protocol": protocol }))
    }

    fn look(rows: &[EntryRow], dir: &Path, now: i64) -> Vec<Certificate> {
        let mut found = find(rows);
        let digests: Vec<_> = found.iter_mut().map(|f| f.read(dir, now)).collect();
        judge_renewals(found, &digests, &mut HashMap::new(), &BTreeMap::new(), now)
    }

    #[test]
    fn judged_by_its_dates() {
        use CertificateState::*;
        let end = START + 90 * DAY;
        for (now, state) in [
            (START - 1, NotYet),
            (START, Ok),
            (end - 15 * DAY, Ok),
            (end - 14 * DAY, Ok),
            (end - 13 * DAY, Soon),
            (end - 1, Soon),
            (end, Expired),
        ] {
            assert_eq!(judge(START, end, now), state, "{now}");
        }
        // Six days: a quarter is 36 hours, and shoes renews it at 48.
        let end = START + 6 * DAY;
        assert_eq!(judge(START, end, end - 48 * 3600), Ok);
        assert_eq!(judge(START, end, end - 35 * 3600), Soon);
    }

    #[test]
    fn a_chain_is_valid_while_all_of_it_is() {
        let (ca_key, key) = (KeyPair::generate().unwrap(), KeyPair::generate().unwrap());
        let mut ca = params(&[], START - 100 * DAY, 130);
        ca.distinguished_name = rcgen::DistinguishedName::new();
        ca.distinguished_name
            .push(DnType::OrganizationName, "Let's Encrypt");
        ca.distinguished_name.push(DnType::CommonName, "R11");
        let root = ca.self_signed(&ca_key).unwrap();
        let leaf = params(&["a.example", "192.0.2.1", "2001:db8::1"], START, 90)
            .signed_by(&key, &Issuer::new(ca, ca_key))
            .unwrap();
        let chain = read_chain(format!("{}{}", leaf.pem(), root.pem()).as_bytes()).unwrap();
        assert_eq!(chain.not_before, START);
        assert_eq!(chain.not_after, START + 30 * DAY);
        assert_eq!(chain.names, ["a.example", "192.0.2.1", "2001:db8::1"]);
        assert_eq!(chain.issuer.as_deref(), Some("Let's Encrypt R11"));
        assert!(!chain.self_signed);
        let alone = read_chain(root.pem().as_bytes()).unwrap();
        assert!(alone.self_signed);
        assert_eq!(alone.names, ["R11"], "no SAN: the common name");
    }

    #[test]
    fn what_is_not_a_certificate() {
        let (cert, key) = certificate(&["a.example"], 90);
        for text in ["", "nonsense", &key, &cert[..cert.len() / 2]] {
            assert_eq!(read_chain(text.as_bytes()), None, "{text}");
        }
        assert!(read_chain(format!("{key}{cert}").as_bytes()).is_some());
    }

    #[test]
    fn found_where_shoes_looks() {
        let dir = tempfile::tempdir().unwrap();
        let (cert, key) = certificate(&["a.example"], 90);
        for file in ["web.pem", "direct.pem", "named.pem"] {
            std::fs::write(dir.path().join(file), &cert).unwrap();
        }
        let path = |cert: &str| json!({ "cert": cert, "key": "k.key" });
        let nested = json!({
            "type": "xhttp",
            "protocol": { "type": "ws", "targets": [{ "protocol": {
                "type": "tls",
                "default_target": { "certificate_source": "web", "protocol": { "type": "tls",
                    "reality_targets": { "b": { "protocol": { "type": "tls",
                        "sni_targets": { "c": { "cert": "named", "key": "k.key" } } } } } } }
            } }] }
        });
        let rows = [
            row(
                "certificate_source",
                json!({ "certificate_source": "web", "type": "files", "cert": "web.pem", "key": "web.key" }),
            ),
            row(
                "certificate_source",
                json!({ "certificate_source": "unused", "type": "files", "cert": "gone.pem", "key": "web.key" }),
            ),
            row("pem", json!({ "pem": "named", "path": "named.pem" })),
            row("pem", json!({ "pem": "a key", "path": "k.key" })),
            tls("one", path("direct.pem")),
            tls("two", path("direct.pem")),
            tls("text", json!({ "cert": cert, "key": key })),
            row(
                "server",
                json!({ "name": "quic", "quic_settings": { "certificate_source": "web" }, "protocol": { "type": "hysteria2" } }),
            ),
            row("server", json!({ "name": "deep", "protocol": nested })),
            // Its own certificate for an exit isn't a listener's.
            row(
                "server",
                json!({ "name": "exit", "protocol": { "type": "socks" }, "rules": [
                { "client_chains": { "protocol": { "type": "tls", "cert": "c.pem", "key": "c.key" } } }] }),
            ),
        ];
        let got = look(&rows, dir.path(), START);
        let seen: Vec<_> = got
            .iter()
            .map(|c| {
                let name = c.entry.as_ref().and_then(|e| e.name.as_deref());
                let used: Vec<_> = c
                    .listeners
                    .iter()
                    .filter_map(|l| l.name.as_deref())
                    .collect();
                (c.kind, name, c.state, used.join(","))
            })
            .collect();
        use CertificateKind as K;
        use CertificateState as S;
        assert_eq!(
            seen,
            [
                (K::Files, Some("web"), S::Ok, "quic,deep".into()),
                (K::Files, Some("unused"), S::Missing, "".into()),
                (K::Path, None, S::Ok, "one,two".into()),
                (K::Inline, None, S::Ok, "text".into()),
                (K::Pem, Some("named"), S::Ok, "deep".into()),
            ]
        );
        assert_eq!(got[3].path, None);
        let answer = serde_json::to_string(&got).unwrap();
        assert!(!answer.contains("BEGIN"), "{answer}");
    }

    #[test]
    fn what_is_turned_off_is_not_read() {
        let source = json!({ "certificate_source": "web", "type": "files", "cert": "/gone.pem", "key": "/gone.key" });
        let mut source = row("certificate_source", source);
        let mut listener = tls("one", json!({ "cert": "/gone.pem", "key": "/gone.key" }));
        source.enabled = Some(false);
        listener.enabled = Some(false);
        assert_eq!(look(&[source, listener], Path::new("/"), START), []);
    }

    fn acme(dir: &str) -> EntryRow {
        row(
            "certificate_source",
            json!({ "certificate_source": "web", "type": "acme", "domains": ["a.example"], "state_dir": dir }),
        )
    }

    /// `state.json` as shoes writes it, with a key in every place it keeps one.
    fn state(cert: Option<&str>, key: &str, retry_at: i64) -> String {
        json!({
            "directory_url": "https://ca.example/dir", "domains": ["a.example"],
            "account_key": key, "credentials": { "key_pkcs8": key }, "certificate": cert,
            "private_key": key, "order_url": null, "order_key": key,
            "retry_at": retry_at, "contacts": [], "ari_retry_at": 0, "ari_renew_at": 0
        })
        .to_string()
    }

    #[test]
    fn an_acme_source_from_its_state_and_no_key() {
        let dir = tempfile::tempdir().unwrap();
        let rows = [acme("acme")];
        let waiting = &look(&rows, dir.path(), START)[0];
        assert_eq!(waiting.state, CertificateState::Waiting);
        assert_eq!(waiting.names, ["a.example"]);

        std::fs::create_dir(dir.path().join("acme")).unwrap();
        let file = dir.path().join("acme/state.json");
        let (cert, key) = certificate(&["a.example"], 90);
        std::fs::write(&file, state(None, &key, START + 60)).unwrap();
        let waiting = &look(&rows, dir.path(), START)[0];
        assert_eq!(waiting.state, CertificateState::Waiting);
        assert_eq!(waiting.retry_at, Some(START + 60));

        std::fs::write(&file, state(Some(&cert), &key, START + 60)).unwrap();
        // Inside its normal renewal time, and still no reason to warn.
        let now = START + 70 * DAY;
        let got = &look(&rows, dir.path(), now)[0];
        assert_eq!(got.state, CertificateState::Ok);
        assert_eq!(got.renews_at, Some(START + 60 * DAY));
        assert_eq!(got.retry_at, None, "that was long ago");
        let body: String = key.lines().skip(1).take(1).collect();
        assert!(!serde_json::to_string(got).unwrap().contains(&body));

        std::fs::write(&file, "{").unwrap();
        let got = &look(&rows, dir.path(), now)[0];
        assert_eq!(got.state, CertificateState::Invalid);
    }

    #[test]
    fn files_that_cannot_be_read() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("big.pem"), vec![b'x'; 1024 * 1024 + 1]).unwrap();
        std::fs::write(dir.path().join("binary.pem"), [0xff, 0xfe]).unwrap();
        std::fs::create_dir(dir.path().join("dir.pem")).unwrap();
        let fifo = dir.path().join("fifo.pem");
        let made = std::process::Command::new("mkfifo").arg(&fifo).status();
        assert!(made.unwrap().success());
        for (file, state) in [
            ("big.pem", CertificateState::Invalid),
            ("binary.pem", CertificateState::Invalid),
            ("dir.pem", CertificateState::Unreadable),
            ("fifo.pem", CertificateState::Unreadable),
            ("none.pem", CertificateState::Missing),
        ] {
            let rows = [tls("one", json!({ "cert": file, "key": "k.key" }))];
            assert_eq!(look(&rows, dir.path(), START)[0].state, state, "{file}");
        }
    }

    fn failed(at: i64, reason: &str, retry_in: Option<i64>) -> FailedRenewal {
        FailedRenewal {
            at,
            reason: reason.to_owned(),
            retry_in,
        }
    }

    #[test]
    fn a_failed_renewal_until_a_newer_certificate() {
        let said = BTreeMap::from([("web".to_owned(), failed(100, "no DNS", Some(60)))]);
        let mut seen = HashMap::new();
        let mut at = |digest: u8, now: i64| {
            let found = find(&[acme("acme")]);
            let mut list = judge_renewals(found, &[Some([digest; 32])], &mut seen, &said, now);
            let c = list.remove(0);
            (c.failure.map(|f| f.reason), c.retry_at)
        };
        assert_eq!(at(1, 110), (Some("no DNS".into()), Some(160)));
        assert_eq!(at(1, 170), (Some("no DNS".into()), None), "trying now");
        assert_eq!(at(2, 180), (None, None), "renewed");
        assert_eq!(at(2, 190), (None, None), "and still");
    }

    #[test]
    fn a_failed_file_is_found_by_its_path() {
        let reason = "certificate file '/c?.pem' and private key file '/k.key': invalid or mismatched certificate/private key";
        let of = |cert: &str, key: &str, reason: &str, now: i64| {
            let said = BTreeMap::from([("@files-1".to_owned(), failed(100, reason, None))]);
            let found = find(&[tls("one", json!({ "cert": cert, "key": key }))]);
            let list = judge_renewals(found, &[None], &mut HashMap::new(), &said, now);
            list[0].failure.is_some()
        };
        assert!(of("/cé.pem", "/k.key", reason, 110), "as shoes logs it");
        assert!(of("/other.pem", "/k.key", reason, 110), "by the key");
        assert!(!of("/other.pem", "/other.key", reason, 110));
        assert!(
            !of("/cé.pem", "/k.key", reason, 400),
            "shoes would repeat it"
        );
        let dates = "certificate file '/c?.pem' and private key file '/k.key': certificate is not currently valid";
        assert!(!of("/cé.pem", "/k.key", dates, 110), "the state says that");
    }

    #[tokio::test]
    async fn out_of_date_is_told_of_what_changes() {
        let dir = tempfile::tempdir().unwrap();
        let (good, _) = certificate(&["a.example"], 36_500);
        let (old, _) = certificate(&["old.example"], 1);
        std::fs::write(dir.path().join("good.pem"), good).unwrap();
        std::fs::write(dir.path().join("old.pem"), old).unwrap();
        let at = |index: u32, mut row: EntryRow| {
            row.index = index;
            row
        };
        let source = |cert: &str| json!({ "certificate_source": "web", "type": "files", "cert": cert, "key": "k.key" });
        let source = |cert: &str| at(0, row("certificate_source", source(cert)));
        let uses = |i, name: &str| at(i, tls(name, json!({ "certificate_source": "web" })));
        let names = async |before: &[EntryRow], after: &[EntryRow]| -> Vec<String> {
            let found = out_of_date(before, after, dir.path()).await.unwrap();
            found.into_iter().flat_map(|c| c.names).collect()
        };
        let none: [String; 0] = [];

        // The certificate, and a listener that uses it.
        assert_eq!(names(&[], &[source("old.pem")]).await, ["old.example"]);
        assert_eq!(
            names(&[source("good.pem")], &[source("old.pem")]).await,
            ["old.example"]
        );
        let before = [source("old.pem"), uses(1, "one")];
        let added = [source("old.pem"), uses(1, "one"), uses(2, "two")];
        assert_eq!(names(&before, &added).await, ["old.example"]);
        // Not where it already is, or where another entry changes.
        let other = at(
            2,
            row(
                "server",
                json!({ "name": "plain", "protocol": { "type": "socks" } }),
            ),
        );
        assert_eq!(
            names(&before, &[source("old.pem"), uses(1, "one"), other]).await,
            none
        );
        assert_eq!(names(&before, &[source("old.pem")]).await, none);
        // Nor one that's fine, or turned off.
        assert_eq!(
            names(&[], &[source("good.pem"), uses(1, "one")]).await,
            none
        );
        let mut off = [source("old.pem")];
        off[0].enabled = Some(false);
        assert_eq!(names(&[], &off).await, none);
    }

    #[test]
    fn the_worst_comes_first() {
        let of = |kind, state, end: i64| {
            let mut found = Found::new(kind, Place::Text(String::new()), None);
            found.certificate.state = state;
            found.certificate.not_after = Some(end);
            found.certificate.names = vec![format!("{end}.example")];
            found.certificate
        };
        use CertificateKind::{Acme, Files};
        use CertificateState::{Expired, Missing, Ok, Soon};
        let mut list = vec![
            of(Files, Ok, 1),
            of(Files, Missing, 2),
            of(Files, Soon, 9),
            of(Files, Soon, 8),
        ];
        let worst = |list: &[Certificate]| summarize(list).worst.and_then(|w| w.name);
        assert_eq!(worst(&list[..2]), None);
        assert_eq!(worst(&list).as_deref(), Some("8.example"));
        list.push(of(Files, Expired, 6));
        assert_eq!(worst(&list).as_deref(), Some("6.example"));
        list.push(of(Acme, Expired, 5));
        assert_eq!(worst(&list).as_deref(), Some("5.example"));
        let s = summarize(&list);
        assert_eq!((s.expired, s.soon), (2, 2));
    }
}
