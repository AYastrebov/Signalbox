//! Users of a listener that isn't WireGuard's (spec 31, stage 1b). Each gets a
//! copy of it, on a port of their own, with credentials of their own in place
//! of the listener's; while it is shared, the listener itself doesn't run.
//!
//! A copy is named `<listener>.<user id>.<tag>`. The tag comes from the user's
//! secret, so new credentials mean a new name, and a connection whose name is
//! no running copy's belongs to someone cut off (`cutoff.rs`).
//!
//! Credentials are derived from the user's secret, never stored. Like a share
//! link, they must not be logged, audited or otherwise returned.

use std::collections::HashSet;
use std::ops::RangeInclusive;

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use ring::hmac;
use serde_json::{Map, Value};

use crate::clients::{Clients, wireguard};
use crate::panel_config::managed::{ManagedEntry, UserPorts};
use crate::panel_config::names::inline_client_names;
use crate::panel_config::{Problem, ProblemSource};
use crate::share::{ShareRequest, canon, share};

/// A user's place on a shared listener. No `Debug`: it holds their secret.
#[derive(Clone)]
pub struct Seat {
    pub user_id: String,
    pub user_name: String,
    /// The user is on.
    pub enabled: bool,
    /// Their access isn't narrowed to other listeners.
    pub allowed: bool,
    /// The listener's mark ([`ManagedEntry::users`]).
    pub template: String,
    /// Which of the listener's ports for users is theirs.
    pub slot: u16,
    pub secret: Vec<u8>,
}

impl Seat {
    pub fn runs(&self) -> bool {
        self.enabled && self.allowed
    }

    fn derive(&self, field: &str) -> hmac::Tag {
        let key = hmac::Key::new(hmac::HMAC_SHA256, &self.secret);
        hmac::sign(&key, format!("{}\0{field}", self.template).as_bytes())
    }

    fn credential(&self, field: &str, shape: Shape) -> String {
        let tag = self.derive(field);
        let bytes = tag.as_ref();
        match shape {
            Shape::Uuid => uuid(bytes),
            Shape::Password => URL_SAFE_NO_PAD.encode(&bytes[..24]),
            Shape::Key(len) => STANDARD.encode(&bytes[..len]),
        }
    }

    /// The end of their copy's name.
    fn suffix(&self) -> String {
        let tag = self.derive("name");
        format!("{}.{}", self.user_id, hex::encode(&tag.as_ref()[..4]))
    }
}

/// A version 4 UUID: shoes takes no other.
fn uuid(bytes: &[u8]) -> String {
    let mut b = [0u8; 16];
    b.copy_from_slice(&bytes[..16]);
    b[6] = b[6] & 0x0f | 0x40;
    b[8] = b[8] & 0x3f | 0x80;
    let h = hex::encode(b);
    format!(
        "{}-{}-{}-{}-{}",
        &h[..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..]
    )
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Shape {
    Uuid,
    Password,
    /// Base64 of a key this long.
    Key(usize),
}

/// Makes the credential of a field, named `<protocol>.<key>`.
type Make<'a> = &'a dyn Fn(&str, Shape) -> String;

const NONE_OF_ITS_OWN: &str =
    "The listener has no password to give each user one of their own: set one first";

/// The credentials of a protocol at the end of a listener's layers: the keys
/// and what each looks like. `None` for one the hub can't share.
fn fields(ty: &str, p: &Map<String, Value>) -> Option<Vec<(&'static str, Shape)>> {
    Some(match ty {
        "vless" => vec![("user_id", Shape::Uuid)],
        "tuic" => vec![("uuid", Shape::Uuid), ("password", Shape::Password)],
        "trojan" | "hysteria2" | "socks" | "http" => vec![("password", Shape::Password)],
        "shadowsocks" => {
            let cipher = p.get("cipher")?.as_str()?;
            let shape = match cipher.strip_prefix("2022-blake3-") {
                Some("aes-128-gcm") => Shape::Key(16),
                Some(_) => Shape::Key(32),
                None => Shape::Password,
            };
            vec![("password", shape)]
        }
        _ => return None,
    })
}

fn no_protocol(ty: &str) -> String {
    format!("A listener with {ty} in it can't be shared with users")
}

/// Puts a user's credentials in every protocol of `p`: whatever way in a
/// listener has must be the user's own.
fn fill(p: &mut Map<String, Value>, make: Make<'_>) -> Result<(), String> {
    let ty = p.get("type").and_then(Value::as_str).unwrap_or("");
    let ty = canon(ty).to_owned();
    let is_text = |v: Option<&Value>| v.and_then(Value::as_str).is_some_and(|s| !s.is_empty());
    match ty.as_str() {
        "tls" => {
            // Old names of the keys, and what has no share links.
            for key in [
                "targets",
                "sni_targets",
                "default_target",
                "shadowtls_targets",
            ] {
                match p.get(key) {
                    None | Some(Value::Null) => {}
                    Some(Value::Object(o)) if o.is_empty() => {}
                    Some(_) => return Err(no_protocol(key)),
                }
            }
            let mut targets: Vec<&mut Value> = Vec::new();
            for (key, v) in p.iter_mut() {
                match (key.as_str(), v) {
                    ("tls_targets" | "reality_targets", Value::Object(o)) => {
                        targets.extend(o.values_mut());
                    }
                    ("default_tls_target", v @ Value::Object(_)) => targets.push(v),
                    _ => {}
                }
            }
            fill_targets(targets, make)
        }
        "websocket" => {
            let targets = match p.get_mut("targets") {
                Some(Value::Array(a)) => a.iter_mut().collect(),
                Some(v @ Value::Object(_)) => vec![v],
                _ => Vec::new(),
            };
            fill_targets(targets, make)
        }
        "anytls" => {
            let user = match p.get("users") {
                Some(Value::Array(a)) => a.first(),
                one => one,
            };
            let mut user = match user {
                Some(Value::Object(u)) if is_text(u.get("password")) => u.clone(),
                _ => return Err(NONE_OF_ITS_OWN.into()),
            };
            let password = make("anytls.password", Shape::Password);
            user.insert("password".into(), password.into());
            p.insert("users".into(), vec![Value::from(user)].into());
            Ok(())
        }
        _ => {
            let fields = fields(&ty, p).ok_or_else(|| no_protocol(&ty))?;
            // SOCKS and HTTP without both let anyone in.
            let named = !matches!(ty.as_str(), "socks" | "http") || is_text(p.get("username"));
            if !named || fields.iter().any(|(key, _)| !is_text(p.get(*key))) {
                return Err(NONE_OF_ITS_OWN.into());
            }
            for (key, shape) in fields {
                p.insert(key.into(), make(&format!("{ty}.{key}"), shape).into());
            }
            Ok(())
        }
    }
}

fn fill_targets(targets: Vec<&mut Value>, make: Make<'_>) -> Result<(), String> {
    if targets.is_empty() {
        return Err(NONE_OF_ITS_OWN.into());
    }
    for target in targets {
        match target.get_mut("protocol") {
            Some(Value::Object(inner)) => fill(inner, make)?,
            _ => return Err(NONE_OF_ITS_OWN.into()),
        }
    }
    Ok(())
}

/// How a listener is shared with users.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Placement {
    /// Each is a peer of it (WireGuard, AmneziaWG).
    Peer,
    /// Each has a copy of it.
    Copy,
}

/// How `entry` is shared with users, or why it can't be.
pub fn placement(entry: &Value) -> Result<Placement, String> {
    if wireguard(entry).is_some() {
        return Ok(Placement::Peer);
    }
    let Some(Value::Object(protocol)) = entry.get("protocol") else {
        return Err("Only a listener can be shared with users".into());
    };
    fill(&mut protocol.clone(), &|_, _| "x".into())?;
    if !inline_client_names(entry).is_empty() || has_wireguard(entry) {
        return Err("The listener has an exit of its own inside it, which every user's copy would have too: make it one of the Exits page first".into());
    }
    // Nothing to give a user otherwise.
    let req = ShareRequest {
        host: "users.invalid".into(),
        port: Some(1),
        insecure: false,
        client: None,
    };
    match share(entry, &req, &Clients::new()) {
        Ok(shared) if !shared.links.is_empty() => Ok(Placement::Copy),
        _ => Err("There are no share links for this listener, so there would be nothing to give its users".into()),
    }
}

/// A WireGuard client among the listener's routes.
fn has_wireguard(v: &Value) -> bool {
    match v {
        Value::Object(o) => {
            o.get("type").and_then(Value::as_str) == Some("wireguard")
                || o.values().any(has_wireguard)
        }
        Value::Array(a) => a.iter().any(has_wireguard),
        _ => false,
    }
}

/// A row shared by copies: its mark and its users' ports.
pub fn copied(row: &ManagedEntry) -> Option<(&str, UserPorts)> {
    let (mark, ports) = (row.users.as_deref()?, row.user_ports?);
    (placement(&row.entry) == Ok(Placement::Copy)).then_some((mark, ports))
}

/// The start of the names of `row`'s copies: its own, if it has one.
pub fn base_name(row: &ManagedEntry) -> String {
    let name = row.entry.get("name").and_then(Value::as_str);
    name.map_or_else(|| format!("listener-{}", row.id), str::to_owned)
}

/// The copy of `row` that `seat` gets, if there is a port for it.
pub fn copy(row: &ManagedEntry, seat: &Seat) -> Option<Value> {
    let (mark, ports) = copied(row)?;
    (seat.template == mark).then(|| copy_at(row, ports, seat))?
}

fn copy_at(row: &ManagedEntry, ports: UserPorts, seat: &Seat) -> Option<Value> {
    let port = ports.port(seat.slot)?;
    let mut entry = row.entry.clone();
    let address = entry.get("address")?.as_str()?;
    let (host, _) = address.rsplit_once(':')?;
    entry["address"] = format!("{host}:{port}").into();
    entry["name"] = format!("{}.{}", base_name(row), seat.suffix()).into();
    let make = |field: &str, shape| seat.credential(field, shape);
    fill(entry.get_mut("protocol")?.as_object_mut()?, &make).ok()?;
    Some(entry)
}

/// The copies of a [`copied`] row that run, as rows.
pub fn copies(
    row: &ManagedEntry,
    mark: &str,
    ports: UserPorts,
    seats: &[Seat],
) -> Vec<ManagedEntry> {
    seats
        .iter()
        .filter(|s| s.template == mark && s.runs() && row.enabled)
        .filter_map(|seat| {
            Some(ManagedEntry {
                entry: copy_at(row, ports, seat)?,
                users: None,
                user_ports: None,
                ..row.clone()
            })
        })
        .collect()
}

/// A copy's name, split: the listener's, and the end that is the user's.
pub fn split_name(name: &str) -> Option<(&str, &str)> {
    let (rest, tag) = name.rsplit_once('.')?;
    let (base, user) = rest.rsplit_once('.')?;
    let is_hex = |s: &str, len| {
        s.len() == len
            && s.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    };
    (is_hex(tag, 8) && is_hex(user, 16)).then(|| (base, &name[base.len() + 1..]))
}

/// The names of the copies among `rows`.
pub fn copy_names(rows: &[ManagedEntry]) -> HashSet<String> {
    rows.iter()
        .filter(|r| r.enabled)
        .filter_map(|r| r.entry.get("name")?.as_str())
        .filter(|name| split_name(name).is_some())
        .map(str::to_owned)
        .collect()
}

/// Where a listener listens: over UDP or not, and each host with its ports.
struct Binds {
    udp: bool,
    at: Vec<(String, Vec<RangeInclusive<u16>>)>,
}

fn binds(entry: &Value) -> Option<Binds> {
    let protocol = entry.get("protocol")?;
    let ty = protocol.get("type").and_then(Value::as_str).unwrap_or("");
    let transport = entry.get("transport").and_then(Value::as_str);
    let listed = entry.get("address").or_else(|| entry.get("addresses"))?;
    let listed: Vec<&str> = match listed {
        Value::Array(a) => a.iter().filter_map(Value::as_str).collect(),
        one => one.as_str().into_iter().collect(),
    };
    let at = listed
        .into_iter()
        .filter_map(|a| {
            let (host, ports) = a.rsplit_once(':')?;
            let ports = ports
                .split(',')
                .filter_map(|p| match p.split_once('-') {
                    Some((a, b)) => Some(a.parse().ok()?..=b.parse().ok()?),
                    None => p.parse().ok().map(|n| n..=n),
                })
                .collect();
            Some((host.trim_matches(['[', ']']).to_owned(), ports))
        })
        .collect();
    Some(Binds {
        udp: matches!(transport, Some("quic" | "udp"))
            || matches!(canon(ty), "wireguard" | "hysteria2" | "tuic"),
        at,
    })
}

/// Whether `entry` listens over UDP.
pub fn is_udp(entry: &Value) -> bool {
    binds(entry).is_some_and(|b| b.udp)
}

fn any_host(h: &str) -> bool {
    h == "0.0.0.0" || h == "::"
}

impl Binds {
    /// Whether `port` is taken, on any host.
    fn takes(&self, udp: bool, port: u16) -> bool {
        let mut ranges = self.at.iter().flat_map(|(_, ranges)| ranges);
        self.udp == udp && ranges.any(|r| r.contains(&port))
    }

    fn meets(&self, other: &Binds) -> bool {
        let hosts = |a: &str, b: &str| a == b || any_host(a) || any_host(b);
        let ports = |a: &[RangeInclusive<u16>], b: &[RangeInclusive<u16>]| {
            a.iter().any(|x| {
                b.iter()
                    .any(|y| x.start() <= y.end() && y.start() <= x.end())
            })
        };
        let one = |(h, p): &(String, Vec<_>)| {
            other.at.iter().any(|(h2, p2)| hosts(h, h2) && ports(p, p2))
        };
        self.udp == other.udp && self.at.iter().any(one)
    }
}

/// The slots of `row`'s ports that other listeners leave free.
pub fn free_slots(row: &ManagedEntry, ports: UserPorts, rows: &[ManagedEntry]) -> Vec<u16> {
    let udp = is_udp(&row.entry);
    let others: Vec<Binds> = rows
        .iter()
        .filter(|r| r.id != row.id && r.enabled && copied(r).is_none())
        .filter_map(|r| binds(&r.entry))
        .collect();
    (0..ports.count())
        .filter(|n| {
            let port = ports.port(*n);
            port.is_some_and(|p| others.iter().all(|o| !o.takes(udp, p)))
        })
        .collect()
}

/// Where a user's copy among `rows` listens where something else does: shoes
/// would say neither whose port it is nor, over UDP, anything at all.
/// `custom` is the YAML editor's entries.
pub fn port_clashes(rows: &[ManagedEntry], custom: &[Value]) -> Vec<Problem> {
    struct Listener<'a> {
        name: &'a str,
        copy_of: Option<&'a str>,
        binds: Binds,
    }
    let rows = rows.iter().filter(|r| r.enabled).map(|r| &r.entry);
    let all: Vec<Listener<'_>> = rows
        .chain(custom)
        .filter_map(|e| {
            let name = e.get("name").and_then(Value::as_str);
            let address = e.get("address").and_then(Value::as_str);
            Some(Listener {
                name: name.or(address).unwrap_or("another listener"),
                copy_of: name.and_then(split_name).map(|(base, _)| base),
                binds: binds(e)?,
            })
        })
        .collect();
    let mut messages: Vec<String> = Vec::new();
    for (i, a) in all.iter().enumerate() {
        let Some(base) = a.copy_of else { continue };
        for (j, b) in all.iter().enumerate() {
            let other = b.copy_of.unwrap_or(b.name);
            // Two copies are seen once.
            if i == j || other == base || (b.copy_of.is_some() && j < i) {
                continue;
            }
            if a.binds.meets(&b.binds) {
                let message = format!(
                    "{other} and a user of {base} have the same port: give {base} other ports for users, or move {other}"
                );
                if !messages.contains(&message) {
                    messages.push(message);
                }
            }
        }
    }
    messages
        .into_iter()
        .map(|message| Problem {
            source: ProblemSource::Rules,
            line: None,
            entry: None,
            message,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PRESETS: [&str; 8] = [
        "anytls",
        "http",
        "hysteria2",
        "socks5",
        "ss2022",
        "trojan-tls",
        "tuic",
        "vless-reality-vision",
    ];

    fn preset(name: &str) -> Value {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/presets")
            .join(format!("{name}.json"));
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn row(entry: Value) -> ManagedEntry {
        ManagedEntry {
            users: Some("t".into()),
            user_ports: Some(UserPorts {
                first: 30000,
                last: 30009,
            }),
            id: 1,
            enabled: true,
            note: String::new(),
            entry,
        }
    }

    fn seat(n: u8) -> Seat {
        Seat {
            user_id: hex::encode([n; 8]),
            user_name: format!("user{n}"),
            enabled: true,
            allowed: true,
            template: "t".into(),
            slot: n.into(),
            secret: vec![n; 32],
        }
    }

    fn links(entry: &Value) -> Vec<String> {
        let req = ShareRequest {
            host: "vpn.example.com".into(),
            port: None,
            insecure: false,
            client: None,
        };
        let shared = share(entry, &req, &Clients::new()).unwrap();
        shared.links.into_iter().map(|l| l.uri).collect()
    }

    /// Every value a share link of `entry` could be told by.
    fn secrets(entry: &Value) -> Vec<String> {
        let mut out = Vec::new();
        crate::secrets::secret_values(entry, &mut out);
        out.retain(|s| entry.to_string().contains(s));
        out
    }

    /// The table, against what the share builder reads: every link of a
    /// preset's copy holds the user's own credentials and none of another's.
    #[test]
    fn every_presets_links_are_the_users_own() {
        for name in PRESETS {
            let r = row(preset(name));
            assert_eq!(placement(&r.entry), Ok(Placement::Copy), "{name}");
            let template = links(&r.entry);
            let one = copy(&r, &seat(1)).unwrap();
            let two = copy(&r, &seat(2)).unwrap();
            assert_eq!(one["address"], "0.0.0.0:30001", "{name}");
            assert_eq!(
                copy(&r, &seat(1)),
                Some(one.clone()),
                "{name}: the same again"
            );
            // A Reality private key is the listener's; the rest differ.
            let kept = |s: &String| r.entry.to_string().contains(s.as_str());
            let own: Vec<_> = secrets(&one).into_iter().filter(|s| !kept(s)).collect();
            assert!(!own.is_empty(), "{name}");
            for s in &own {
                assert!(!two.to_string().contains(s.as_str()), "{name}");
            }
            let (one, two) = (links(&one), links(&two));
            assert_eq!((one.len(), two.len()), (template.len(), template.len()));
            for link in &one {
                let userinfo = |l: &str| l.split('@').next().unwrap().to_owned();
                assert!(link.contains(":30001"), "{link}");
                for other in two.iter().chain(&template) {
                    assert_ne!(userinfo(link), userinfo(other), "{name}");
                }
            }
        }
    }

    #[test]
    fn credentials_are_what_shoes_takes() {
        let s = seat(1);
        let id = s.credential("vless.user_id", Shape::Uuid);
        assert_eq!((id.len(), &id[14..15]), (36, "4"));
        assert!("89ab".contains(&id[19..20]), "{id}");
        for (cipher, len) in [
            ("2022-blake3-aes-128-gcm", 16),
            ("2022-blake3-aes-256-gcm", 32),
            ("2022-blake3-chacha20-ietf-poly1305", 32),
        ] {
            let mut entry = preset("ss2022");
            entry["protocol"]["cipher"] = cipher.into();
            let copy = copy(&row(entry), &s).unwrap();
            let key = STANDARD.decode(copy["protocol"]["password"].as_str().unwrap());
            assert_eq!(key.unwrap().len(), len, "{cipher}");
        }
        // Another listener, and another field, give others.
        let there = Seat {
            template: "u".into(),
            ..s.clone()
        };
        let password = s.credential("trojan.password", Shape::Password);
        assert_ne!(
            password,
            there.credential("trojan.password", Shape::Password)
        );
        assert_ne!(password, s.credential("tuic.password", Shape::Password));
    }

    #[test]
    fn every_way_in_is_the_users_and_routes_stay() {
        let exit = json!({ "type": "vless", "user_id": "theirs" });
        let rules = json!([{ "masks": ["0.0.0.0/0"], "action": "allow",
            "client_chains": [{ "chain": [{ "address": "a:1", "protocol": exit }] }] }]);
        let vless = json!({ "type": "vless", "user_id": "x" });
        let entry = json!({
            "address": "[::]:443",
            "protocol": { "type": "tls",
                "tls_targets": {
                    "a.example": { "cert": "c", "key": "k", "protocol": vless, "override_rules": rules },
                    "b.example": { "cert": "c", "key": "k", "protocol": { "type": "ws",
                        "targets": [{ "matching_path": "/w", "protocol": vless }] } },
                },
            },
            "rules": rules,
        });
        let copy = copy(&row(entry.clone()), &seat(3)).unwrap();
        let t = &copy["protocol"]["tls_targets"];
        let own = t["a.example"]["protocol"]["user_id"].clone();
        assert_ne!(own, "x");
        assert_eq!(
            t["b.example"]["protocol"]["targets"][0]["protocol"]["user_id"],
            own
        );
        assert_eq!(t["a.example"]["override_rules"], rules);
        assert_eq!(copy["rules"], rules);
        assert_eq!(copy["address"], "[::]:30003");
        let (base, end) = split_name(copy["name"].as_str().unwrap()).unwrap();
        assert_eq!((base, end), ("listener-1", seat(3).suffix().as_str()));

        // One way in that isn't anyone's own.
        let mut open = entry;
        open["protocol"]["tls_targets"]["c.example"] =
            json!({ "protocol": { "type": "forward", "targets": "a:1" } });
        assert!(placement(&open).is_err());
    }

    #[test]
    fn what_cant_be_shared_says_why() {
        let l = |protocol: Value| json!({ "address": "0.0.0.0:1", "protocol": protocol });
        let target = json!({ "protocol": { "type": "trojan", "password": "p" } });
        for (entry, why) in [
            (l(json!({ "type": "socks" })), "no password"),
            (l(json!({ "type": "http", "password": "p" })), "no password"),
            (
                l(json!({ "type": "mixed", "username": "u", "password": "p" })),
                "mixed",
            ),
            (l(json!({ "type": "tls" })), "no password"),
            (
                l(
                    json!({ "type": "tls", "default_tls_target": target, "shadowtls_targets": { "a": target } }),
                ),
                "shadowtls",
            ),
            (
                l(
                    json!({ "type": "tls", "default_tls_target": target, "targets": { "a": target } }),
                ),
                "targets",
            ),
            (
                l(json!({ "type": "trojan", "password": "p" })),
                "no share links",
            ),
            (
                json!({ "path": "/run/s", "protocol": { "type": "ss", "cipher": "aes-128-gcm", "password": "p" } }),
                "no share links",
            ),
            (json!({ "client_group": "x" }), "Only a listener"),
        ] {
            let got = placement(&entry).unwrap_err();
            assert!(got.contains(why), "{entry}: {got}");
        }
        for client in [
            json!({ "name": "nl", "address": "a:1", "protocol": { "type": "socks" } }),
            json!({ "address": "a:1", "protocol": { "type": "wireguard" } }),
        ] {
            let mut entry = preset("ss2022");
            entry["rules"] = json!([{ "masks": ["0.0.0.0/0"], "action": "allow",
                "client_chains": [{ "chain": [client] }] }]);
            let got = placement(&entry).unwrap_err();
            assert!(got.contains("exit of its own"), "{got}");
        }
    }

    #[test]
    fn copies_are_of_those_let_in() {
        let mut r = row(preset("ss2022"));
        let off = Seat {
            enabled: false,
            ..seat(2)
        };
        let narrowed = Seat {
            allowed: false,
            ..seat(3)
        };
        let past = Seat {
            slot: 10,
            ..seat(4)
        };
        let elsewhere = Seat {
            template: "u".into(),
            ..seat(5)
        };
        let seats = [seat(1), off, narrowed, past, elsewhere];
        let ports = r.user_ports.unwrap();
        let on = copies(&r, "t", ports, &seats);
        assert_eq!(on.len(), 1);
        let name = on[0].entry["name"].as_str().unwrap();
        assert!(name.ends_with(&seat(1).suffix()));
        assert_eq!(copy_names(&on), HashSet::from([name.to_owned()]));
        r.enabled = false;
        assert!(copies(&r, "t", ports, &seats).is_empty());
    }

    #[test]
    fn a_name_splits_only_if_it_is_a_copys() {
        let end = "0123456789abcdef.89abcdef";
        assert_eq!(split_name(&format!("a.b.{end}")), Some(("a.b", end)));
        for name in [
            "a",
            "a.b.c",
            "0123456789abcdef.89abcdef",
            "a.0123456789abcdeg.89abcdef",
        ] {
            assert_eq!(split_name(name), None, "{name}");
        }
    }

    #[test]
    fn ports_others_have_are_left_to_them() {
        let r = row(preset("ss2022"));
        let mut other = row(
            json!({ "address": "127.0.0.1:30001-30003,30005", "protocol": { "type": "socks" } }),
        );
        other.id = 2;
        (other.users, other.user_ports) = (None, None);
        let rows = [r.clone(), other.clone()];
        let ports = r.user_ports.unwrap();
        assert_eq!(free_slots(&r, ports, &rows), [0, 4, 6, 7, 8, 9]);
        // Over UDP they are free.
        let udp = row(preset("hysteria2"));
        assert_eq!(free_slots(&udp, ports, &rows).len(), 10);

        let full = [copies(&r, "t", ports, &[seat(1), seat(2)]), vec![other]].concat();
        let p = port_clashes(&full, &[]);
        assert_eq!(p.len(), 1, "{p:?}");
        assert!(p[0].message.contains("a user of shadowsocks"), "{p:?}");
        // The YAML editor's, on another address.
        let yaml = |a: &str| [json!({ "address": a, "protocol": { "type": "socks" } })];
        assert!(port_clashes(&full[..2], &yaml("10.0.0.1:30002")).len() == 1);
        assert!(port_clashes(&full[..2], &yaml("0.0.0.0:30007")).is_empty());
        let mut quic = yaml("0.0.0.0:30002");
        quic[0]["transport"] = "quic".into();
        assert!(port_clashes(&full[..2], &quic).is_empty());
    }
}
