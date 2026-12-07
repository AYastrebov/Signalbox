//! A WireGuard client's `.conf` (spec 32, stage 2), for the share builder
//! (`share.rs`). No I/O. The text holds the client's private key.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Map, Value};

/// shoes' tunnel MTU without an `mtu`: 1408 less what `amnezia` adds to every
/// packet, at least 1280 (`effective_mtu`, src/config/types/wireguard.rs).
const DEFAULT_MTU: u64 = 1408;
const MIN_MTU: u64 = 1280;

/// Resolvers inside the tunnel, reached through the listener like any other
/// traffic.
const DNS: &str = "1.1.1.1, 1.0.0.1";

/// AmneziaWG's `.conf` names for shoes' keys, in the order configs list them.
/// The flag marks version 3 keys: an older client refuses a config that names
/// one, so those are left out where they set nothing.
const AMNEZIA: &[(&str, &str, bool)] = &[
    ("jc", "Jc", false),
    ("jmin", "Jmin", false),
    ("jmax", "Jmax", false),
    ("s1", "S1", false),
    ("s2", "S2", false),
    ("s3", "S3", false),
    ("s4", "S4", false),
    ("h1", "H1", false),
    ("h2", "H2", false),
    ("h3", "H3", false),
    ("h4", "H4", false),
    ("i1", "I1", false),
    ("i2", "I2", false),
    ("i3", "I3", false),
    ("i4", "I4", false),
    ("i5", "I5", false),
    ("header_protection_key", "HeaderProtectionKey", true),
    ("content_padding_addition", "ContentPaddingAddition", true),
    ("rekey_after_time", "RekeyAfterTime", true),
    ("rekey_timeout", "RekeyTimeout", true),
    ("reject_after_time", "RejectAfterTime", true),
    ("keepalive_timeout", "KeepaliveTimeout", true),
    ("max_handshake_attempts", "MaxHandshakeAttempts", true),
    ("random_trailers", "RandomTrailers", true),
    ("disable_cookies", "DisableCookies", true),
];

/// Strings of a key that shoes reads as a list.
pub fn strings(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Array(a)) => a
            .iter()
            .filter_map(|v| v.as_str().map(|s| s.trim().to_owned()))
            .collect(),
        Some(Value::String(s)) => vec![s.trim().to_owned()],
        _ => Vec::new(),
    }
}

/// The client's own addresses: the single hosts among the peer's
/// `allowed_ips`, or all of them when there is none.
pub fn addresses(peer: &Map<String, Value>) -> Vec<String> {
    let all = strings(peer.get("allowed_ips"));
    let hosts: Vec<String> = all
        .iter()
        .filter(|a| a.ends_with("/32") || a.ends_with("/128"))
        .cloned()
        .collect();
    if hosts.is_empty() { all } else { hosts }
}

/// A value's text in a `.conf`; `None` when it has none.
fn amnezia_value(key: &str, v: &Value) -> Option<String> {
    match v {
        Value::Bool(true) => Some("on".into()),
        Value::Number(n) => Some(n.to_string()),
        // shoes takes the key as hex too; configs hold base64.
        Value::String(s) if key == "header_protection_key" => {
            let hex = hex::decode(s.trim()).ok().filter(|b| b.len() == 32);
            Some(hex.map_or_else(|| s.trim().to_owned(), |b| STANDARD.encode(b)))
        }
        Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_owned()),
        _ => None,
    }
}

pub struct Conf<'a> {
    /// The listener's `protocol` object.
    pub protocol: &'a Map<String, Value>,
    /// The client's entry in its `peers`.
    pub peer: &'a Map<String, Value>,
    pub client_private_key: &'a str,
    pub server_public_key: &'a str,
    /// `host:port`.
    pub endpoint: &'a str,
}

impl Conf<'_> {
    pub fn text(&self) -> String {
        let mut out = String::from("[Interface]\n");
        // One value, one line: a line break in a value would start another key.
        let mut line = |key: &str, value: &str| {
            let value: String = value.chars().filter(|c| !c.is_control()).collect();
            out.push_str(&format!("{key} = {value}\n"));
        };
        let amnezia = self.protocol.get("amnezia").and_then(Value::as_object);
        line("PrivateKey", self.client_private_key);
        line("Address", &addresses(self.peer).join(", "));
        line("DNS", DNS);
        let s4 = amnezia
            .and_then(|a| a.get("s4"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let mtu = self
            .protocol
            .get("mtu")
            .and_then(Value::as_u64)
            .unwrap_or_else(|| DEFAULT_MTU.saturating_sub(s4).max(MIN_MTU));
        line("MTU", &mtu.to_string());
        for (key, name, v3) in AMNEZIA {
            let value = amnezia
                .and_then(|a| a.get(*key))
                .and_then(|v| amnezia_value(key, v));
            match value {
                Some(v) if !(*v3 && v == "0") => line(name, &v),
                _ => {}
            }
        }
        line("\n[Peer]\nPublicKey", self.server_public_key);
        if let Some(psk) = self.peer.get("pre_shared_key").and_then(Value::as_str) {
            line("PresharedKey", psk);
        }
        line("Endpoint", self.endpoint);
        line("AllowedIPs", "0.0.0.0/0, ::/0");
        line("PersistentKeepalive", "25");
        out
    }
}

/// A file name for a client's config. Apps name the tunnel after it, and take
/// 15 of these characters at most; a name with none of them falls back to the
/// address.
pub fn filename(name: &str, addresses: &[String]) -> String {
    let clean = |s: &str| -> String {
        s.split(|c: char| !(c.is_ascii_alphanumeric() || "_=+.-".contains(c)))
            .filter(|p| !p.is_empty())
            .collect::<Vec<_>>()
            .join("-")
            .trim_start_matches(['-', '.'])
            .chars()
            .take(15)
            .collect::<String>()
            .trim_end_matches(['-', '.'])
            .to_owned()
    };
    let mut stem = clean(name);
    if stem.is_empty() {
        let ip = addresses.first().and_then(|a| a.split('/').next());
        let tail = ip.and_then(|ip| ip.rsplit(['.', ':']).next());
        stem = clean(&format!("wg-{}", tail.unwrap_or_default()));
    }
    format!("{stem}.conf")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn filenames_fit_a_tunnel_name() {
        let at = ["10.77.0.2/32".to_string()];
        assert_eq!(filename("phone", &at), "phone.conf");
        assert_eq!(filename("Anna's new phone", &at), "Anna-s-new-phon.conf");
        assert_eq!(filename("../../etc/passwd", &at), "etc-passwd.conf");
        assert_eq!(filename("Телефон", &at), "wg-2.conf");
        assert_eq!(filename("Телефон 2", &at), "2.conf");
        assert_eq!(filename("Телефон", &[]), "wg.conf");
    }

    #[test]
    fn a_line_break_in_a_value_adds_no_line() {
        let protocol = json!({ "amnezia": { "i1": "<r 8>\nPostUp = x" } });
        let peer = json!({ "allowed_ips": ["10.0.0.2/32", "192.168.5.0/24"] });
        let text = Conf {
            protocol: protocol.as_object().unwrap(),
            peer: peer.as_object().unwrap(),
            client_private_key: "k",
            server_public_key: "p",
            endpoint: "h:1",
        }
        .text();
        assert!(text.contains("\nI1 = <r 8>PostUp = x\n"), "{text}");
        assert!(text.contains("\nAddress = 10.0.0.2/32\n"), "{text}");
    }

    #[test]
    fn the_mtu_follows_shoes() {
        let mtu = |protocol: Value| {
            let peer = Map::new();
            let text = Conf {
                protocol: protocol.as_object().unwrap(),
                peer: &peer,
                client_private_key: "",
                server_public_key: "",
                endpoint: "",
            }
            .text();
            let line = text.lines().find(|l| l.starts_with("MTU")).unwrap();
            line.to_owned()
        };
        assert_eq!(mtu(json!({})), "MTU = 1408");
        assert_eq!(mtu(json!({ "amnezia": { "s4": 20 } })), "MTU = 1388");
        assert_eq!(mtu(json!({ "amnezia": { "s4": 500 } })), "MTU = 1280");
        assert_eq!(
            mtu(json!({ "mtu": 1300, "amnezia": { "s4": 20 } })),
            "MTU = 1300"
        );
    }
}
