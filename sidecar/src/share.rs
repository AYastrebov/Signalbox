//! The share-link builder (spec 29; spec 24 §7's "one link builder"): a
//! stored server entry in, one standard client URI per credential out, or
//! for WireGuard one config file per client (spec 32). No I/O. The link formats are client conventions, not shoes', so every shape
//! here is pinned by a golden test.
//!
//! A link is a credential: callers must not log, audit or store what this
//! returns.

use std::net::IpAddr;

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde::Serialize;
use serde_json::{Map, Value};

use crate::clients::{Clients, canonical_key};
use crate::wireguard_conf::{Conf, addresses, filename};

/// What the entry doesn't say and the operator supplies.
#[derive(Debug, Clone)]
pub struct ShareRequest {
    /// The name or address clients reach the server by.
    pub host: String,
    /// The port clients use, when it isn't the listener's (NAT, a forward).
    pub port: Option<u16>,
    /// The client must not verify the certificate (a self-signed one).
    pub insecure: bool,
    /// Only this WireGuard client's config (its public key); every client's
    /// without.
    pub client: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct Link {
    /// Which credential of the listener this is: a target's name, a user's.
    /// Empty when the listener has one.
    pub label: String,
    /// The link's scheme.
    pub protocol: &'static str,
    pub uri: String,
    /// Parameters the builder chose rather than read from the entry.
    pub assumed: Vec<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct Unsupported {
    pub label: String,
    /// shoes' protocol type, as written.
    pub protocol: String,
    /// A stable code the panel words: `no_link_format`, `needs_tls`,
    /// `vless_encryption`, `reality_mldsa65`, `trojan_shadowsocks`,
    /// `bad_key`, `no_credential`, `client_key_unknown`.
    pub reason: &'static str,
}

/// One client's config file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct ClientConfig {
    /// The client's name, or its address when it has none.
    pub label: String,
    pub filename: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default, utoipa::ToSchema)]
pub struct Shared {
    pub links: Vec<Link>,
    /// Config files, for protocols whose clients take one (WireGuard).
    pub configs: Vec<ClientConfig>,
    pub unsupported: Vec<Unsupported>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShareError {
    /// Not a listener: no `address` and `protocol`.
    NotServer,
    /// `host` isn't a hostname or an IP literal.
    BadHost,
    /// The listener's address has no single port, and none was given.
    NoPort,
    /// The listener has no such client.
    NoClient,
}

impl std::fmt::Display for ShareError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            ShareError::NotServer => "only a listener has share links",
            ShareError::BadHost => "host must be a hostname or an IP address",
            ShareError::NoPort => "the listener's address has no single port; give the port",
            ShareError::NoClient => "the listener has no such client",
        })
    }
}

/// The address as it sits in a URI's authority, and as an SNI when it's a
/// name.
struct Host {
    authority: String,
    name: Option<String>,
}

fn parse_host(raw: &str) -> Result<Host, ShareError> {
    let s = raw.trim();
    let bare = s
        .strip_prefix('[')
        .and_then(|x| x.strip_suffix(']'))
        .unwrap_or(s);
    if let Ok(ip) = bare.parse::<IpAddr>() {
        return Ok(Host {
            authority: match ip {
                IpAddr::V4(v4) => v4.to_string(),
                IpAddr::V6(v6) => format!("[{v6}]"),
            },
            name: None,
        });
    }
    let label_ok = |l: &str| {
        !l.is_empty()
            && l.len() <= 63
            && !l.starts_with('-')
            && !l.ends_with('-')
            && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    };
    if s.is_empty() || s.len() > 253 || !s.split('.').all(label_ok) {
        return Err(ShareError::BadHost);
    }
    let name = s.to_ascii_lowercase();
    Ok(Host {
        authority: name.clone(),
        name: Some(name),
    })
}

/// RFC 3986 percent-encoding of everything but the unreserved characters.
pub(crate) fn enc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn text<'a>(o: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    o.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn obj<'a>(o: &'a Map<String, Value>, key: &str) -> Option<&'a Map<String, Value>> {
    o.get(key).and_then(Value::as_object)
}

/// shoes' canonical spelling of a protocol type.
pub(crate) fn canon(ty: &str) -> &str {
    match ty {
        "ss" => "shadowsocks",
        "hy2" => "hysteria2",
        "tuicv5" => "tuic",
        "socks5" => "socks",
        "ws" => "websocket",
        "splithttp" => "xhttp",
        other => other,
    }
}

/// The layers a credential sits behind, outermost first.
#[derive(Clone, Default)]
struct Path {
    label: Vec<String>,
    /// `tls` or `reality`, with the name clients send.
    security: Option<Security>,
    transport: Option<Transport>,
}

#[derive(Clone)]
enum Security {
    Tls {
        sni: Option<String>,
        alpn: Vec<String>,
        vision: bool,
    },
    Reality {
        sni: String,
        public_key: String,
        short_id: String,
        vision: bool,
    },
}

/// What carries the credential's protocol over HTTP.
#[derive(Clone)]
enum Transport {
    Ws(Ws),
    Xhttp(Xhttp),
}

#[derive(Clone)]
struct Ws {
    path: String,
    /// Early data carried in `Sec-WebSocket-Protocol`, the form clients'
    /// `ed=` means.
    early_data: Option<u64>,
}

#[derive(Clone)]
struct Xhttp {
    path: String,
    /// The `Host` the server requires, if it names one.
    host: Option<String>,
    mode: String,
    /// Xray's `extra`: what else the server requires of a client.
    extra: Option<Map<String, Value>>,
}

struct Builder<'a> {
    host: Host,
    port: u16,
    insecure: bool,
    name: &'a str,
    clients: &'a Clients,
    out: Shared,
}

impl Builder<'_> {
    fn refuse(&mut self, path: &Path, protocol: &str, reason: &'static str) {
        self.out.unsupported.push(Unsupported {
            label: path.label.join(" · "),
            protocol: protocol.to_owned(),
            reason,
        });
    }

    fn push(
        &mut self,
        path: &Path,
        protocol: &'static str,
        userinfo: &str,
        query: Vec<(&str, String)>,
        assumed: Vec<&'static str>,
    ) {
        let label = path.label.join(" · ");
        let title = if label.is_empty() {
            self.name.to_owned()
        } else {
            format!("{} · {label}", self.name)
        };
        let mut uri = format!("{protocol}://");
        if !userinfo.is_empty() {
            uri.push_str(userinfo);
            uri.push('@');
        }
        uri.push_str(&format!("{}:{}", self.host.authority, self.port));
        if !query.is_empty() {
            let q: Vec<String> = query
                .iter()
                .map(|(k, v)| format!("{k}={}", enc(v)))
                .collect();
            uri.push('?');
            uri.push_str(&q.join("&"));
        }
        uri.push('#');
        uri.push_str(&enc(&title));
        self.out.links.push(Link {
            label,
            protocol,
            uri,
            assumed,
        });
    }

    /// The `security`, `sni`, `fp`, Reality and WebSocket parameters shared by
    /// the VLESS and Trojan links (the Xray convention).
    fn stream_query(
        &self,
        path: &Path,
        flow: bool,
        assumed: &mut Vec<&'static str>,
    ) -> Vec<(&'static str, String)> {
        let mut q: Vec<(&'static str, String)> = Vec::new();
        // shoes has no Vision over XHTTP.
        let xhttp = matches!(path.transport, Some(Transport::Xhttp(_)));
        match &path.security {
            None => q.push(("security", "none".into())),
            Some(Security::Tls { sni, alpn, vision }) => {
                q.push(("security", "tls".into()));
                if let Some(name) = sni.clone().or_else(|| self.host.name.clone()) {
                    if sni.is_none() {
                        assumed.push("sni");
                    }
                    q.push(("sni", name));
                }
                if !alpn.is_empty() {
                    q.push(("alpn", alpn.join(",")));
                }
                q.push(("fp", "chrome".into()));
                assumed.push("fp");
                if self.insecure {
                    q.push(("allowInsecure", "1".into()));
                }
                if flow && *vision && !xhttp {
                    q.push(("flow", "xtls-rprx-vision".into()));
                }
            }
            Some(Security::Reality {
                sni,
                public_key,
                short_id,
                vision,
            }) => {
                q.push(("security", "reality".into()));
                q.push(("sni", sni.clone()));
                q.push(("pbk", public_key.clone()));
                q.push(("sid", short_id.clone()));
                q.push(("fp", "chrome".into()));
                assumed.push("fp");
                if flow && *vision && !xhttp {
                    q.push(("flow", "xtls-rprx-vision".into()));
                }
            }
        }
        let host = match &path.security {
            Some(Security::Tls { sni: Some(s), .. }) => Some(s.clone()),
            Some(Security::Reality { sni, .. }) => Some(sni.clone()),
            _ => self.host.name.clone(),
        };
        match &path.transport {
            None => q.push(("type", "tcp".into())),
            Some(Transport::Ws(ws)) => {
                q.push(("type", "ws".into()));
                q.push(("path", ws.path.clone()));
                if let Some(host) = host {
                    q.push(("host", host));
                }
                if let Some(ed) = ws.early_data {
                    q.push(("ed", ed.to_string()));
                }
            }
            Some(Transport::Xhttp(x)) => {
                q.push(("type", "xhttp".into()));
                q.push(("path", x.path.clone()));
                if let Some(host) = x.host.clone().or(host) {
                    q.push(("host", host));
                }
                q.push(("mode", x.mode.clone()));
                if let Some(extra) = &x.extra {
                    q.push(("extra", Value::Object(extra.clone()).to_string()));
                }
            }
        }
        q
    }

    /// One protocol object at the end of `path`.
    fn protocol(&mut self, p: &Map<String, Value>, path: &Path, quic: bool) {
        let ty = text(p, "type").unwrap_or("");
        match canon(ty) {
            "tls" => self.tls(p, path),
            "websocket" => self.websocket(p, path),
            "xhttp" => self.xhttp(p, path, quic),
            "wireguard" if path.security.is_none() && path.transport.is_none() => {
                self.wireguard(p, path);
            }
            "vless" => {
                let Some(id) = text(p, "user_id") else {
                    return self.refuse(path, ty, "no_credential");
                };
                // The client's `encryption` string can't be derived from the
                // server's `decryption`.
                if p.get("decryption").is_some_and(|v| !v.is_null()) {
                    return self.refuse(path, ty, "vless_encryption");
                }
                let mut assumed = Vec::new();
                let mut q = vec![("encryption", "none".to_owned())];
                q.extend(self.stream_query(path, true, &mut assumed));
                self.push(path, "vless", &enc(id), q, assumed);
            }
            "trojan" => {
                let Some(password) = text(p, "password") else {
                    return self.refuse(path, ty, "no_credential");
                };
                if p.get("shadowsocks").is_some_and(|v| !v.is_null()) {
                    return self.refuse(path, ty, "trojan_shadowsocks");
                }
                if path.security.is_none() {
                    return self.refuse(path, ty, "needs_tls");
                }
                let mut assumed = Vec::new();
                let q = self.stream_query(path, false, &mut assumed);
                self.push(path, "trojan", &enc(password), q, assumed);
            }
            "anytls" => {
                let Some(Security::Tls { sni, .. }) = &path.security else {
                    return self.refuse(path, ty, "needs_tls");
                };
                if path.transport.is_some() {
                    return self.refuse(path, ty, "no_link_format");
                }
                let sni = sni.clone();
                let mut users: Vec<(Option<String>, String)> = Vec::new();
                if let Some(pw) = text(p, "password") {
                    users.push((None, pw.to_owned()));
                }
                for u in p
                    .get("users")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    if let Some(pw) = u.as_object().and_then(|u| text(u, "password")) {
                        let name = u.as_object().and_then(|u| text(u, "name"));
                        users.push((name.map(str::to_owned), pw.to_owned()));
                    }
                }
                if users.is_empty() {
                    return self.refuse(path, ty, "no_credential");
                }
                let several = users.len() > 1;
                for (name, pw) in users {
                    let mut at = path.clone();
                    if several && let Some(name) = name {
                        at.label.push(name);
                    }
                    let (q, assumed) = self.tls_only_query(sni.as_deref(), "insecure");
                    self.push(&at, "anytls", &enc(&pw), q, assumed);
                }
            }
            "shadowsocks" => {
                let (Some(cipher), Some(password)) = (text(p, "cipher"), text(p, "password"))
                else {
                    return self.refuse(path, ty, "no_credential");
                };
                if path.security.is_some() || path.transport.is_some() {
                    return self.refuse(path, ty, "no_link_format");
                }
                // SIP002: base64url of `method:password`; the 2022 ciphers'
                // userinfo is percent-encoded instead (SIP022).
                let userinfo = if cipher.starts_with("2022-") {
                    format!("{}:{}", enc(cipher), enc(password))
                } else {
                    URL_SAFE_NO_PAD.encode(format!("{cipher}:{password}"))
                };
                self.push(path, "ss", &userinfo, Vec::new(), Vec::new());
            }
            "hysteria2" if quic => {
                let Some(password) = text(p, "password") else {
                    return self.refuse(path, ty, "no_credential");
                };
                let (mut q, assumed) = self.tls_only_query(None, "insecure");
                if let Some(obfs) = obj(p, "obfs")
                    && let Some(pw) = text(obfs, "password")
                {
                    q.push(("obfs", "salamander".into()));
                    q.push(("obfs-password", pw.to_owned()));
                }
                self.push(path, "hysteria2", &enc(password), q, assumed);
            }
            "tuic" if quic => {
                let (Some(uuid), Some(password)) = (text(p, "uuid"), text(p, "password")) else {
                    return self.refuse(path, ty, "no_credential");
                };
                let (mut q, assumed) = self.tls_only_query(None, "allow_insecure");
                q.push(("alpn", "h3".into()));
                q.push(("udp_relay_mode", "native".into()));
                let userinfo = format!("{}:{}", enc(uuid), enc(password));
                self.push(path, "tuic", &userinfo, q, assumed);
            }
            "socks" | "http" if path.security.is_none() && path.transport.is_none() => {
                let scheme = if canon(ty) == "socks" {
                    "socks"
                } else {
                    "http"
                };
                let userinfo = match (text(p, "username"), text(p, "password")) {
                    // v2rayN's form for SOCKS: base64 of `user:pass`.
                    (Some(u), Some(pw)) if scheme == "socks" => {
                        STANDARD.encode(format!("{u}:{pw}"))
                    }
                    (Some(u), Some(pw)) => format!("{}:{}", enc(u), enc(pw)),
                    _ => String::new(),
                };
                self.push(path, scheme, &userinfo, Vec::new(), Vec::new());
            }
            _ => self.refuse(path, ty, "no_link_format"),
        }
    }

    /// `sni` and the skip-verification flag for the links that carry nothing
    /// else about TLS (AnyTLS, Hysteria2, TUIC).
    fn tls_only_query(
        &self,
        sni: Option<&str>,
        insecure_key: &'static str,
    ) -> (Vec<(&'static str, String)>, Vec<&'static str>) {
        let mut q = Vec::new();
        let mut assumed = Vec::new();
        if let Some(name) = sni.map(str::to_owned).or_else(|| self.host.name.clone()) {
            if sni.is_none() {
                assumed.push("sni");
            }
            q.push(("sni", name));
        }
        if self.insecure {
            q.push((insecure_key, "1".into()));
        }
        (q, assumed)
    }

    fn tls(&mut self, p: &Map<String, Value>, path: &Path) {
        if path.security.is_some() || path.transport.is_some() {
            return self.refuse(path, "tls", "no_link_format");
        }
        let several = ["tls_targets", "reality_targets", "shadowtls_targets"]
            .iter()
            .map(|k| obj(p, k).map_or(0, Map::len))
            .sum::<usize>()
            + usize::from(obj(p, "default_tls_target").is_some())
            > 1;
        let alpn_of = |t: &Map<String, Value>| -> Vec<String> {
            let list = t.get("alpn_protocols").or_else(|| t.get("alpn_protocol"));
            match list {
                Some(Value::String(s)) => vec![s.clone()],
                Some(Value::Array(a)) => a
                    .iter()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect(),
                _ => Vec::new(),
            }
        };
        let vision = |t: &Map<String, Value>| t.get("vision") == Some(&Value::Bool(true));
        for (sni, target) in obj(p, "tls_targets").into_iter().flatten() {
            let Some(t) = target.as_object() else {
                continue;
            };
            let mut at = path.clone();
            if several {
                at.label.push(sni.clone());
            }
            at.security = Some(Security::Tls {
                sni: Some(sni.clone()),
                alpn: alpn_of(t),
                vision: vision(t),
            });
            self.inner(t, &at);
        }
        if let Some(t) = obj(p, "default_tls_target") {
            let mut at = path.clone();
            if several {
                at.label.push("default".into());
            }
            at.security = Some(Security::Tls {
                sni: None,
                alpn: alpn_of(t),
                vision: vision(t),
            });
            self.inner(t, &at);
        }
        for (sni, target) in obj(p, "reality_targets").into_iter().flatten() {
            let Some(t) = target.as_object() else {
                continue;
            };
            let mut at = path.clone();
            if several {
                at.label.push(sni.clone());
            }
            let inner_type = obj(t, "protocol")
                .and_then(|i| text(i, "type"))
                .unwrap_or("reality");
            // The client's `pqv` is the ML-DSA-65 verify key, which only
            // shoes derives from the seed.
            if t.get("mldsa65_seed").is_some_and(|v| !v.is_null()) {
                self.refuse(&at, inner_type, "reality_mldsa65");
                continue;
            }
            let Some(public_key) = text(t, "private_key").and_then(crate::generate::reality_public)
            else {
                self.refuse(&at, inner_type, "bad_key");
                continue;
            };
            let short_id = match t.get("short_ids").or_else(|| t.get("short_id")) {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Array(a)) => a
                    .first()
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                _ => String::new(),
            };
            at.security = Some(Security::Reality {
                sni: sni.clone(),
                public_key,
                short_id,
                vision: vision(t),
            });
            self.inner(t, &at);
        }
        for (sni, _) in obj(p, "shadowtls_targets").into_iter().flatten() {
            let mut at = path.clone();
            at.label.push(sni.clone());
            self.refuse(&at, "shadowtls", "no_link_format");
        }
    }

    fn inner(&mut self, target: &Map<String, Value>, at: &Path) {
        match obj(target, "protocol") {
            Some(inner) => self.protocol(inner, at, false),
            None => self.refuse(at, "", "no_credential"),
        }
    }

    /// A config for each client whose private key the hub keeps.
    fn wireguard(&mut self, p: &Map<String, Value>, path: &Path) {
        let server = text(p, "private_key").and_then(crate::generate::wireguard_public);
        let Some(server_public_key) = server else {
            return self.refuse(path, "wireguard", "bad_key");
        };
        let peers = p.get("peers").and_then(Value::as_array);
        let peers: Vec<_> = peers
            .into_iter()
            .flatten()
            .filter_map(Value::as_object)
            .collect();
        if peers.is_empty() {
            return self.refuse(path, "wireguard", "no_credential");
        }
        let endpoint = format!("{}:{}", self.host.authority, self.port);
        for peer in peers {
            let key = text(peer, "public_key").and_then(canonical_key);
            let client = key.as_ref().and_then(|k| self.clients.get(k));
            let at = addresses(peer);
            let label = match client {
                Some(c) => c.name.clone(),
                None => at.first().cloned().unwrap_or_default(),
            };
            let Some(private_key) = client.and_then(|c| c.private_key.as_deref()) else {
                let mut path = path.clone();
                path.label.push(label);
                self.refuse(&path, "wireguard", "client_key_unknown");
                continue;
            };
            let text = Conf {
                protocol: p,
                peer,
                client_private_key: private_key,
                server_public_key: &server_public_key,
                endpoint: &endpoint,
            }
            .text();
            self.out.configs.push(ClientConfig {
                filename: filename(&label, &at),
                label,
                text,
            });
        }
    }

    /// XHTTP, in Xray's link form: `type=xhttp` with its path, host and mode,
    /// and in `extra` the headers and sizes the server requires, if any.
    fn xhttp(&mut self, p: &Map<String, Value>, path: &Path, quic: bool) {
        if path.transport.is_some() {
            return self.refuse(path, "xhttp", "no_link_format");
        }
        let mut at = path.clone();
        if quic {
            // HTTP/3: the listener's QUIC is the TLS.
            at.security = Some(Security::Tls {
                sni: None,
                alpn: vec!["h3".into()],
                vision: false,
            });
        }
        let mut extra = Map::new();
        // A header with several values accepts any one of them.
        let headers: Map<String, Value> = obj(p, "matching_headers")
            .into_iter()
            .flatten()
            .filter_map(|(name, v)| {
                let v = match v {
                    Value::Array(a) => a.first()?,
                    v => v,
                };
                Some((name.clone(), Value::from(v.as_str()?)))
            })
            .collect();
        if !headers.is_empty() {
            extra.insert("headers".into(), Value::Object(headers));
        }
        // The server refuses padding and POSTs outside these, so its client
        // keeps to them.
        for (ours, xray) in [
            ("x_padding_bytes", "xPaddingBytes"),
            ("sc_max_each_post_bytes", "scMaxEachPostBytes"),
        ] {
            if let Some(v @ (Value::Number(_) | Value::String(_))) = p.get(ours) {
                extra.insert(xray.into(), v.clone());
            }
        }
        at.transport = Some(Transport::Xhttp(Xhttp {
            path: text(p, "path").unwrap_or("/").to_owned(),
            host: text(p, "host").map(str::to_owned),
            mode: text(p, "mode").unwrap_or("auto").to_owned(),
            extra: (!extra.is_empty()).then_some(extra),
        }));
        self.inner(p, &at);
    }

    fn websocket(&mut self, p: &Map<String, Value>, path: &Path) {
        if path.transport.is_some() {
            return self.refuse(path, "websocket", "no_link_format");
        }
        let targets: Vec<&Map<String, Value>> = match p.get("targets") {
            Some(Value::Array(a)) => a.iter().filter_map(Value::as_object).collect(),
            Some(Value::Object(o)) => vec![o],
            _ => Vec::new(),
        };
        let several = targets.len() > 1;
        for t in targets {
            let ws_path = text(t, "matching_path").unwrap_or("/").to_owned();
            let mut at = path.clone();
            if several {
                at.label.push(ws_path.clone());
            }
            // Clients' `ed=` puts the data in Sec-WebSocket-Protocol, which
            // is what shoes reads when no header (or that one) is named.
            let header = text(t, "early_data_header_name");
            let early_data = t
                .get("max_early_data")
                .and_then(Value::as_u64)
                .filter(|n| *n > 0)
                .filter(|_| {
                    header.is_none_or(|h| h.eq_ignore_ascii_case("Sec-WebSocket-Protocol"))
                });
            at.transport = Some(Transport::Ws(Ws {
                path: ws_path,
                early_data,
            }));
            self.inner(t, &at);
        }
    }
}

/// The port of a listener's `address` (`host:port`), when it has one port.
fn listener_port(address: &str) -> Option<u16> {
    address.rsplit_once(':')?.1.parse().ok().filter(|p| *p != 0)
}

/// A WireGuard `protocol` with only the peer `client`.
fn only_client(protocol: &Map<String, Value>, client: &str) -> Option<Map<String, Value>> {
    let key = canonical_key(client)?;
    let is_it = |p: &&Value| {
        let k = p.get("public_key").and_then(Value::as_str);
        k.and_then(canonical_key).as_ref() == Some(&key)
    };
    let peer = protocol.get("peers")?.as_array()?.iter().find(is_it)?;
    let mut one = protocol.clone();
    one.insert("peers".into(), Value::Array(vec![peer.clone()]));
    Some(one)
}

/// The share links of one server entry, in shoes' own shape. `clients` is
/// what the hub knows about WireGuard clients.
pub fn share(entry: &Value, req: &ShareRequest, clients: &Clients) -> Result<Shared, ShareError> {
    let e = entry.as_object().ok_or(ShareError::NotServer)?;
    let (Some(address), Some(protocol)) = (text(e, "address"), obj(e, "protocol")) else {
        return Err(ShareError::NotServer);
    };
    let host = parse_host(&req.host)?;
    let port = req
        .port
        .filter(|p| *p != 0)
        .or_else(|| listener_port(address))
        .ok_or(ShareError::NoPort)?;
    let ty = text(protocol, "type").unwrap_or("");
    let quic = text(e, "transport") == Some("quic") || matches!(canon(ty), "hysteria2" | "tuic");
    let mut b = Builder {
        host,
        port,
        insecure: req.insecure,
        name: text(e, "name").unwrap_or(ty),
        clients,
        out: Shared::default(),
    };
    let one = match &req.client {
        Some(c) => Some(only_client(protocol, c).ok_or(ShareError::NoClient)?),
        None => None,
    };
    b.protocol(one.as_ref().unwrap_or(protocol), &Path::default(), quic);
    Ok(b.out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn req(host: &str) -> ShareRequest {
        ShareRequest {
            host: host.into(),
            port: None,
            insecure: false,
            client: None,
        }
    }

    /// With no WireGuard client known.
    fn share(entry: &Value, req: &ShareRequest) -> Result<Shared, ShareError> {
        super::share(entry, req, &Clients::new())
    }

    fn preset(name: &str) -> Value {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/presets")
            .join(format!("{name}.json"));
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn uris(entry: &Value, r: &ShareRequest) -> Vec<String> {
        let shared = share(entry, r).unwrap();
        assert_eq!(shared.unsupported, Vec::new());
        shared.links.into_iter().map(|l| l.uri).collect()
    }

    const UUID1: &str = "00000000-0000-4000-8000-000000000001";
    const UUID2: &str = "00000000-0000-4000-8000-000000000002";

    /// One golden URI per stage 1 preset, from the fixtures the forms write.
    #[test]
    fn presets_have_golden_links() {
        let r = req("vpn.example.com");
        let golden = [
            (
                "vless-reality-vision",
                "vless://00000000-0000-4000-8000-000000000001@vpn.example.com:20000?encryption=none&security=reality&sni=www.google.com&pbk=PbhIN0uexJNbJySJEe8XUL6dYDi1GZMAdgtThBWSRSY&sid=0123456789abcdef&fp=chrome&flow=xtls-rprx-vision&type=tcp#vless-reality".to_owned(),
            ),
            (
                "trojan-tls",
                format!("trojan://{UUID1}@vpn.example.com:20000?security=tls&sni=vpn.example.com&fp=chrome&type=tcp#trojan"),
            ),
            (
                "anytls",
                format!("anytls://{UUID1}@vpn.example.com:20000?sni=vpn.example.com#anytls"),
            ),
            (
                "hysteria2",
                format!("hysteria2://{UUID1}@vpn.example.com:20000?sni=vpn.example.com#hysteria2"),
            ),
            (
                "tuic",
                format!("tuic://{UUID1}:{UUID2}@vpn.example.com:20000?sni=vpn.example.com&alpn=h3&udp_relay_mode=native#tuic"),
            ),
            (
                "ss2022",
                "ss://2022-blake3-aes-256-gcm:MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY%3D@vpn.example.com:20000#shadowsocks".to_owned(),
            ),
            (
                "socks5",
                format!("socks://{}@vpn.example.com:20000#socks5", STANDARD.encode(format!("user:{UUID1}"))),
            ),
            (
                "http",
                format!("http://user:{UUID1}@vpn.example.com:20000#http"),
            ),
        ];
        for (name, uri) in &golden {
            assert_eq!(uris(&preset(name), &r), vec![uri.clone()], "{name}");
        }
        // AmneziaWG clients take a config, not a link: the golden tests below.
        let shared = share(&preset("amneziawg"), &r).unwrap();
        assert_eq!(shared.unsupported[0].reason, "no_credential");
        assert_eq!(
            std::fs::read_dir(
                std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/presets")
            )
            .unwrap()
            .count(),
            golden.len() + 1,
            "a preset without a golden link"
        );
    }

    /// RFC 7748 §6.1's pairs: Alice is the server, Bob the client.
    const ALICE: &str = "dwdtCnMYpX08FsFyUbJmRd9ML4frwJkqsXf7pR25LCo=";
    const ALICE_PUBLIC: &str = "hSDwCYkwp1R0i33ctD73Wg2/Og0mOBr066SpjqqbTmo=";
    const BOB: &str = "XasIfmJKikt54X+Lg4AO5m87sSkmGLb9HC+LJ/+I4Os=";
    const BOB_PUBLIC: &str = "3p7bfXt9wbTTW2HC7OQ1Nz+DQ8hbeGdNrfx+FG+IK08=";
    const PSK: &str = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";

    /// The preset with `patch` over its protocol and Bob as its client.
    fn wireguard(patch: Value) -> Value {
        let mut e = preset("amneziawg");
        let p = e["protocol"].as_object_mut().unwrap();
        p.insert("private_key".into(), ALICE.into());
        p.insert(
            "peers".into(),
            json!([{ "public_key": BOB_PUBLIC, "pre_shared_key": PSK, "allowed_ips": ["10.77.0.2/32"] }]),
        );
        for (k, v) in patch.as_object().unwrap() {
            p.insert(k.clone(), v.clone());
        }
        e
    }

    fn bob() -> Clients {
        let client = crate::clients::Client {
            name: "Bob's phone".into(),
            private_key: Some(BOB.into()),
        };
        Clients::from([(BOB_PUBLIC.to_owned(), client)])
    }

    fn config(entry: &Value, r: &ShareRequest) -> String {
        let shared = super::share(entry, r, &bob()).unwrap();
        assert_eq!(shared.unsupported, Vec::new());
        assert_eq!(shared.links, Vec::new());
        let [c] = &shared.configs[..] else {
            panic!("{} configs", shared.configs.len())
        };
        assert_eq!(c.label, "Bob's phone");
        assert_eq!(c.filename, "Bob-s-phone.conf");
        c.text.clone()
    }

    #[test]
    fn plain_wireguard_has_a_golden_config() {
        let mut entry = wireguard(json!({ "mtu": null }));
        entry["protocol"].as_object_mut().unwrap().remove("amnezia");
        assert_eq!(
            config(&entry, &req("vpn.example.com")),
            format!(
                "[Interface]\nPrivateKey = {BOB}\nAddress = 10.77.0.2/32\nDNS = 1.1.1.1, 1.0.0.1\nMTU = 1408\n\
                 \n[Peer]\nPublicKey = {ALICE_PUBLIC}\nPresharedKey = {PSK}\nEndpoint = vpn.example.com:20000\n\
                 AllowedIPs = 0.0.0.0/0, ::/0\nPersistentKeepalive = 25\n"
            )
        );
    }

    #[test]
    fn amneziawg_2_has_a_golden_config() {
        let mut r = req("2001:db8::1");
        r.port = Some(443);
        assert_eq!(
            config(&wireguard(json!({})), &r),
            format!(
                "[Interface]\nPrivateKey = {BOB}\nAddress = 10.77.0.2/32\nDNS = 1.1.1.1, 1.0.0.1\nMTU = 1280\n\
                 Jc = 5\nJmin = 60\nJmax = 140\nS1 = 37\nS2 = 88\nS3 = 21\nS4 = 14\n\
                 H1 = 104729-1104729\nH2 = 600000000-601000000\nH3 = 1200000000-1201000000\nH4 = 1900000000-1901000000\n\
                 \n[Peer]\nPublicKey = {ALICE_PUBLIC}\nPresharedKey = {PSK}\nEndpoint = [2001:db8::1]:443\n\
                 AllowedIPs = 0.0.0.0/0, ::/0\nPersistentKeepalive = 25\n"
            )
        );
    }

    #[test]
    fn amneziawg_3_1_has_a_golden_config() {
        let hex_key = "3031323334353637383961626364656630313233343536373839616263646566";
        let entry = wireguard(json!({ "amnezia": {
            "jc": 4, "jmin": 40, "jmax": 90, "s1": 12, "s2": 12, "s3": 12, "s4": 12,
            "h1": 5, "h2": "6-9", "h3": 10, "h4": 11, "i1": "<b 0xc3><r 8>",
            "header_protection_key": hex_key, "content_padding_addition": 0,
            "rekey_after_time": "110-130", "random_trailers": true, "disable_cookies": false,
        } }));
        assert_eq!(
            config(&entry, &req("vpn.example.com")),
            format!(
                "[Interface]\nPrivateKey = {BOB}\nAddress = 10.77.0.2/32\nDNS = 1.1.1.1, 1.0.0.1\nMTU = 1280\n\
                 Jc = 4\nJmin = 40\nJmax = 90\nS1 = 12\nS2 = 12\nS3 = 12\nS4 = 12\n\
                 H1 = 5\nH2 = 6-9\nH3 = 10\nH4 = 11\nI1 = <b 0xc3><r 8>\n\
                 HeaderProtectionKey = {PSK}\nRekeyAfterTime = 110-130\nRandomTrailers = on\n\
                 \n[Peer]\nPublicKey = {ALICE_PUBLIC}\nPresharedKey = {PSK}\nEndpoint = vpn.example.com:20000\n\
                 AllowedIPs = 0.0.0.0/0, ::/0\nPersistentKeepalive = 25\n"
            )
        );
    }

    #[test]
    fn a_client_is_asked_for_by_its_key() {
        let mut entry = wireguard(json!({}));
        let other = json!({ "public_key": ALICE_PUBLIC, "allowed_ips": ["10.77.0.3/32"] });
        let peers = entry["protocol"]["peers"].as_array_mut().unwrap();
        peers.push(other);
        let mut r = req("vpn.example.com");
        let both = super::share(&entry, &r, &bob()).unwrap();
        assert_eq!(both.configs.len(), 1);
        assert_eq!(both.unsupported[0].reason, "client_key_unknown");
        assert_eq!(both.unsupported[0].label, "10.77.0.3/32");
        r.client = Some(BOB_PUBLIC.into());
        config(&entry, &r);
        r.client = Some(PSK.into());
        assert_eq!(super::share(&entry, &r, &bob()), Err(ShareError::NoClient));
    }

    #[test]
    fn reality_public_key_is_derived_not_the_private_one() {
        let entry = preset("vless-reality-vision");
        let uri = &uris(&entry, &req("vpn.example.com"))[0];
        let private = entry["protocol"]["reality_targets"]["www.google.com"]["private_key"]
            .as_str()
            .unwrap();
        assert!(!uri.contains(private));
        assert!(uri.contains(&format!(
            "pbk={}",
            crate::generate::reality_public(private).unwrap()
        )));
    }

    #[test]
    fn says_what_it_assumed() {
        let r = req("vpn.example.com");
        let links = |n: &str| share(&preset(n), &r).unwrap().links;
        assert_eq!(links("vless-reality-vision")[0].assumed, vec!["fp"]);
        // A default target names no SNI: the address stands in.
        assert_eq!(links("trojan-tls")[0].assumed, vec!["sni", "fp"]);
        assert_eq!(links("hysteria2")[0].assumed, vec!["sni"]);
        assert_eq!(links("ss2022")[0].assumed, Vec::<&str>::new());
    }

    #[test]
    fn an_ip_address_gives_no_sni_and_ipv6_is_bracketed() {
        assert_eq!(
            uris(&preset("hysteria2"), &req("203.0.113.7")),
            vec![format!("hysteria2://{UUID1}@203.0.113.7:20000#hysteria2")]
        );
        for host in ["2001:db8::1", "[2001:db8::1]"] {
            assert_eq!(
                uris(&preset("http"), &req(host)),
                vec![format!("http://user:{UUID1}@[2001:db8::1]:20000#http")]
            );
        }
    }

    #[test]
    fn port_override_and_self_signed() {
        let r = ShareRequest {
            host: "vpn.example.com".into(),
            port: Some(443),
            insecure: true,
            client: None,
        };
        assert_eq!(
            uris(&preset("trojan-tls"), &r),
            vec![format!(
                "trojan://{UUID1}@vpn.example.com:443?security=tls&sni=vpn.example.com&fp=chrome&allowInsecure=1&type=tcp#trojan"
            )]
        );
        assert_eq!(
            uris(&preset("anytls"), &r),
            vec![format!(
                "anytls://{UUID1}@vpn.example.com:443?sni=vpn.example.com&insecure=1#anytls"
            )]
        );
        assert_eq!(
            uris(&preset("tuic"), &r),
            vec![format!(
                "tuic://{UUID1}:{UUID2}@vpn.example.com:443?sni=vpn.example.com&allow_insecure=1&alpn=h3&udp_relay_mode=native#tuic"
            )]
        );
        // Reality verifies by its key, never by a certificate.
        assert!(!uris(&preset("vless-reality-vision"), &r)[0].contains("nsecure"));
    }

    #[test]
    fn percent_encodes_credentials_and_names() {
        let entry = json!({
            "name": "дом #1",
            "address": "0.0.0.0:443",
            "protocol": {"type": "tls", "tls_targets": {"a.example.com": {
                "cert": "c", "key": "k",
                "protocol": {"type": "trojan", "password": "p@ss/w#rd é"},
            }}},
        });
        assert_eq!(
            uris(&entry, &req("VPN.Example.com")),
            vec![
                "trojan://p%40ss%2Fw%23rd%20%C3%A9@vpn.example.com:443?security=tls&sni=a.example.com&fp=chrome&type=tcp#%D0%B4%D0%BE%D0%BC%20%231"
            ]
        );
    }

    #[test]
    fn one_link_per_target_and_user_labelled() {
        let key = "SMFZpWMQNbIuNgT2q2sGkGRyt0WuG8DZ2i-AsVJpRWk";
        let target = |id: &str| {
            json!({"private_key": key, "short_ids": ["ab"], "dest": "x:443",
                   "protocol": {"type": "vless", "user_id": id}})
        };
        let entry = json!({
            "name": "edge", "address": "0.0.0.0:443",
            "protocol": {"type": "tls", "reality_targets": {
                "www.google.com": target(UUID1), "www.apple.com": target(UUID2),
            }},
        });
        let shared = share(&entry, &req("vpn.example.com")).unwrap();
        let labels: Vec<&str> = shared.links.iter().map(|l| l.label.as_str()).collect();
        assert_eq!(labels, ["www.google.com", "www.apple.com"]);
        assert!(
            shared.links[1]
                .uri
                .ends_with("#edge%20%C2%B7%20www.apple.com")
        );
        // No vision: no flow.
        assert!(!shared.links[0].uri.contains("flow="));

        let anytls = json!({
            "name": "any", "address": "0.0.0.0:443",
            "protocol": {"type": "tls", "tls_targets": {"a.example.com": {
                "cert": "c", "key": "k",
                "protocol": {"type": "anytls", "users": [
                    {"name": "ann", "password": "one"}, {"name": "bob", "password": "two"},
                ]},
            }}},
        });
        let shared = share(&anytls, &req("vpn.example.com")).unwrap();
        assert_eq!(
            shared
                .links
                .iter()
                .map(|l| (l.label.as_str(), l.uri.as_str()))
                .collect::<Vec<_>>(),
            [
                (
                    "ann",
                    "anytls://one@vpn.example.com:443?sni=a.example.com#any%20%C2%B7%20ann"
                ),
                (
                    "bob",
                    "anytls://two@vpn.example.com:443?sni=a.example.com#any%20%C2%B7%20bob"
                ),
            ]
        );
    }

    #[test]
    fn vless_over_websocket_in_tls() {
        let entry = json!({
            "name": "ws", "address": "0.0.0.0:443",
            "protocol": {"type": "tls", "tls_targets": {"a.example.com": {
                "cert": "c", "key": "k", "alpn_protocols": ["http/1.1"],
                "protocol": {"type": "ws", "targets": [
                    {"matching_path": "/v", "max_early_data": 2048,
                     "protocol": {"type": "vless", "user_id": UUID1}},
                    {"matching_path": "/t", "max_early_data": 1024, "early_data_header_name": "X-Early",
                     "protocol": {"type": "trojan", "password": "pw"}},
                ]},
            }}},
        });
        assert_eq!(
            uris(&entry, &req("vpn.example.com")),
            vec![
                format!("vless://{UUID1}@vpn.example.com:443?encryption=none&security=tls&sni=a.example.com&alpn=http%2F1.1&fp=chrome&type=ws&path=%2Fv&host=a.example.com&ed=2048#ws%20%C2%B7%20%2Fv"),
                // Early data in another header has no `ed=` form.
                "trojan://pw@vpn.example.com:443?security=tls&sni=a.example.com&alpn=http%2F1.1&fp=chrome&type=ws&path=%2Ft&host=a.example.com#ws%20%C2%B7%20%2Ft".to_owned(),
            ]
        );
    }

    #[test]
    fn vless_over_xhttp() {
        let r = req("vpn.example.com");
        // Through a CDN: the Host is the SNI's, and nothing else is required.
        let cdn = json!({
            "name": "x", "address": "0.0.0.0:2087",
            "protocol": {"type": "tls", "tls_targets": {"a.example.com": {
                "cert": "c", "key": "k", "alpn_protocols": ["h2", "http/1.1"], "vision": true,
                "protocol": {"type": "xhttp", "path": "/p",
                    "protocol": {"type": "vless", "user_id": UUID1}},
            }}},
        });
        assert_eq!(
            uris(&cdn, &r),
            vec![format!(
                "vless://{UUID1}@vpn.example.com:2087?encryption=none&security=tls&sni=a.example.com&alpn=h2%2Chttp%2F1.1&fp=chrome&type=xhttp&path=%2Fp&host=a.example.com&mode=auto#x"
            )]
        );
        // What the server requires goes in `extra`; a header's first value.
        let mut strict = cdn.clone();
        strict["protocol"]["tls_targets"]["a.example.com"]["protocol"] = json!({
            "type": "splithttp", "path": "/p", "host": "cdn.example.com", "mode": "stream-up",
            "matching_headers": {"X-Key": ["new", "old"], "X-Two": "2"},
            "x_padding_bytes": "200-800", "sc_max_each_post_bytes": 500000, "no_sse_header": true,
            "protocol": {"type": "trojan", "password": "pw"},
        });
        let extra = r#"{"headers":{"X-Key":"new","X-Two":"2"},"xPaddingBytes":"200-800","scMaxEachPostBytes":500000}"#;
        assert_eq!(
            uris(&strict, &r),
            vec![format!(
                "trojan://pw@vpn.example.com:2087?security=tls&sni=a.example.com&alpn=h2%2Chttp%2F1.1&fp=chrome&type=xhttp&path=%2Fp&host=cdn.example.com&mode=stream-up&extra={}#x",
                enc(extra)
            )]
        );
        // HTTP/3: the listener's QUIC is the TLS.
        let h3 = json!({
            "name": "h3", "address": "0.0.0.0:443", "transport": "quic",
            "quic_settings": {"cert": "c", "key": "k"},
            "protocol": {"type": "xhttp", "path": "/p", "protocol": {"type": "vless", "user_id": UUID1}},
        });
        let s = share(&h3, &r).unwrap();
        assert_eq!(
            s.links[0].uri,
            format!(
                "vless://{UUID1}@vpn.example.com:443?encryption=none&security=tls&sni=vpn.example.com&alpn=h3&fp=chrome&type=xhttp&path=%2Fp&host=vpn.example.com&mode=auto#h3"
            )
        );
        assert_eq!(s.links[0].assumed, ["sni", "fp"]);
        // Cleartext, and what has no link inside it.
        let plain = |inner: Value| {
            json!({"name": "c", "address": "0.0.0.0:80",
                   "protocol": {"type": "xhttp", "protocol": inner}})
        };
        assert_eq!(
            uris(&plain(json!({"type": "vless", "user_id": UUID1})), &r),
            vec![format!(
                "vless://{UUID1}@vpn.example.com:80?encryption=none&security=none&type=xhttp&path=%2F&host=vpn.example.com&mode=auto#c"
            )]
        );
        let s = share(
            &plain(json!({"type": "ss", "cipher": "aes-128-gcm", "password": "p"})),
            &r,
        );
        assert_eq!(s.unwrap().unsupported[0].reason, "no_link_format");
        let s = share(
            &plain(json!({"type": "xhttp", "protocol": {"type": "vless", "user_id": UUID1}})),
            &r,
        );
        assert_eq!(s.unwrap().unsupported[0].protocol, "xhttp");
    }

    #[test]
    fn names_what_has_no_link() {
        let reasons = |entry: Value| -> Vec<(String, &'static str)> {
            let s = share(&entry, &req("vpn.example.com")).unwrap();
            assert_eq!(s.links, Vec::new());
            s.unsupported
                .into_iter()
                .map(|u| (u.protocol, u.reason))
                .collect()
        };
        let top = |p: Value| json!({"address": "0.0.0.0:1", "protocol": p});
        assert_eq!(
            reasons(top(json!({"type": "snell", "password": "x"}))),
            [("snell".into(), "no_link_format")]
        );
        assert_eq!(
            reasons(top(json!({"type": "trojan", "password": "x"}))),
            [("trojan".into(), "needs_tls")]
        );
        assert_eq!(
            reasons(top(json!({"type": "vless"}))),
            [("vless".into(), "no_credential")]
        );
        assert_eq!(
            reasons(top(
                json!({"type": "vless", "user_id": UUID1, "decryption": "mlkem768x25519plus.native.600s.KEY"})
            )),
            [("vless".into(), "vless_encryption")]
        );
        let reality = |extra: Value| {
            let mut t = json!({"private_key": "SMFZpWMQNbIuNgT2q2sGkGRyt0WuG8DZ2i-AsVJpRWk", "dest": "x:443",
                               "protocol": {"type": "vless", "user_id": UUID1}});
            t.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            top(json!({"type": "tls", "reality_targets": {"www.google.com": t}}))
        };
        assert_eq!(
            reasons(reality(json!({"mldsa65_seed": "seed"}))),
            [("vless".into(), "reality_mldsa65")]
        );
        assert_eq!(
            reasons(reality(json!({"private_key": "short"}))),
            [("vless".into(), "bad_key")]
        );
    }

    #[test]
    fn refuses_what_is_not_a_listener_or_a_host() {
        let r = req("vpn.example.com");
        assert_eq!(
            share(&json!({"client_group": "x"}), &r),
            Err(ShareError::NotServer)
        );
        assert_eq!(
            share(&json!({"device_name": "tun0"}), &r),
            Err(ShareError::NotServer)
        );
        for host in [
            "",
            "a b",
            "http://x",
            "x:443",
            "-a.example",
            "a..b",
            "exa_mple.com",
            "x/y",
        ] {
            assert_eq!(
                share(&preset("http"), &req(host)),
                Err(ShareError::BadHost),
                "{host:?}"
            );
        }
        let ranged = json!({"address": "0.0.0.0:2000-2010", "protocol": {"type": "socks"}});
        assert_eq!(share(&ranged, &r), Err(ShareError::NoPort));
        let with_port = ShareRequest {
            port: Some(2005),
            ..r
        };
        assert_eq!(
            uris(&ranged, &with_port),
            vec!["socks://vpn.example.com:2005#socks"]
        );
    }
}
