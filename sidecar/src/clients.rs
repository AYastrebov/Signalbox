//! What the hub remembers about WireGuard clients (spec 32, stage 2): a name
//! and, when the hub made the key, the private key, by the peer's public key
//! (`wireguard_clients`, migration 6). The peer itself is in the config.
//!
//! A private key leaves this module only for the config builder
//! (`share.rs`); callers must not log, audit or otherwise return it.

use std::collections::HashMap;
use std::net::Ipv4Addr;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;

use serde_json::{Map, Value};

use crate::db::Db;
use crate::wireguard_conf::strings;

/// How long a record may wait for its peer to be applied: the review may sit
/// open, and a cancelled one leaves the record behind.
pub const UNUSED_SECS: i64 = 24 * 60 * 60;

/// One client's record. No `Debug`: it holds a private key.
#[derive(Clone)]
pub struct Client {
    pub name: String,
    pub private_key: Option<String>,
}

/// Every record, by public key.
pub type Clients = HashMap<String, Client>;

/// A WireGuard key as `wg` writes it, or `None` when it isn't one.
pub fn canonical_key(key: &str) -> Option<String> {
    let raw = STANDARD.decode(key.trim()).ok()?;
    (raw.len() == 32).then(|| STANDARD.encode(raw))
}

pub async fn all(db: &Db) -> anyhow::Result<Clients> {
    db.call(|c| {
        c.prepare("SELECT public_key, name, private_key FROM wireguard_clients")?
            .query_map([], |r| {
                Ok((
                    r.get(0)?,
                    Client {
                        name: r.get(1)?,
                        private_key: r.get(2)?,
                    },
                ))
            })?
            .collect()
    })
    .await
}

/// Adds a record, or renames one; a private key already kept stays.
pub async fn save(
    db: &Db,
    public_key: &str,
    name: &str,
    private_key: Option<&str>,
    now: i64,
) -> anyhow::Result<()> {
    let row = (
        public_key.to_owned(),
        name.to_owned(),
        private_key.map(str::to_owned),
        now,
    );
    db.call(move |c| {
        c.execute(
            "INSERT INTO wireguard_clients (public_key, name, private_key, created_at) \
             VALUES (?1, ?2, ?3, ?4) ON CONFLICT(public_key) DO UPDATE SET \
             name = excluded.name, created_at = excluded.created_at, \
             private_key = COALESCE(excluded.private_key, private_key)",
            row,
        )
    })
    .await?;
    Ok(())
}

/// Adds a record for a client made elsewhere, or keeps the one there is: its
/// name stays, and so does its private key, unless it had none.
pub async fn import(
    db: &Db,
    public_key: &str,
    name: &str,
    private_key: Option<&str>,
    now: i64,
) -> anyhow::Result<()> {
    let row = (
        public_key.to_owned(),
        name.to_owned(),
        private_key.map(str::to_owned),
        now,
    );
    db.call(move |c| {
        c.execute(
            "INSERT INTO wireguard_clients (public_key, name, private_key, created_at) \
             VALUES (?1, ?2, ?3, ?4) ON CONFLICT(public_key) DO UPDATE SET \
             created_at = excluded.created_at, \
             private_key = COALESCE(private_key, excluded.private_key)",
            row,
        )
    })
    .await?;
    Ok(())
}

/// Drops the records no kept revision mentions, but those saved since
/// `before`. The live config is a kept revision.
pub async fn prune(db: &Db, before: i64) -> anyhow::Result<()> {
    db.call(move |c| {
        c.execute(
            "DELETE FROM wireguard_clients WHERE created_at < ?1 AND NOT EXISTS \
             (SELECT 1 FROM config_revisions WHERE instr(managed_json, public_key) > 0 \
              OR instr(custom_yaml, public_key) > 0)",
            [before],
        )
    })
    .await?;
    Ok(())
}

/// The `protocol` of a WireGuard listener.
pub fn wireguard(entry: &Value) -> Option<&Map<String, Value>> {
    let p = entry.get("protocol")?.as_object()?;
    (p.get("type")?.as_str()? == "wireguard" && entry.get("address").is_some()).then_some(p)
}

pub fn peers(protocol: &Map<String, Value>) -> &[Value] {
    let peers = protocol.get("peers").and_then(Value::as_array);
    peers.map_or(&[], Vec::as_slice)
}

pub fn key_of(peer: &Value) -> Option<String> {
    canonical_key(peer.get("public_key")?.as_str()?)
}

/// `10.0.0.1/24` as its address and prefix; `None` for IPv6 and anything else.
pub fn cidr(text: &str) -> Option<(u32, u32)> {
    let (ip, prefix) = text.split_once('/').unwrap_or((text, "32"));
    let ip: Ipv4Addr = ip.parse().ok()?;
    let prefix = prefix.parse().ok().filter(|p| *p <= 32)?;
    Some((u32::from(ip), prefix))
}

/// The first and last address of a network.
pub fn span((ip, prefix): (u32, u32)) -> (u32, u32) {
    let hosts = u32::MAX.checked_shr(prefix).unwrap_or(0);
    (ip & !hosts, ip | hosts)
}

/// The first address of the listener's IPv4 network that neither it nor a
/// client uses, and that isn't in `taken` (its users' addresses).
pub fn next_address(protocol: &Map<String, Value>, taken: &[String]) -> Option<String> {
    let own: Vec<_> = strings(protocol.get("addresses"))
        .iter()
        .filter_map(|a| cidr(a))
        .collect();
    let net = *own.iter().find(|(_, prefix)| *prefix < 31)?;
    let mut used: Vec<(u32, u32)> = peers(protocol)
        .iter()
        .flat_map(|p| strings(p.get("allowed_ips")))
        .chain(taken.iter().cloned())
        .filter_map(|a| cidr(&a).map(span))
        .collect();
    used.extend(own.iter().map(|(ip, _)| (*ip, *ip)));
    let (first, last) = span(net);
    // Between the network and broadcast addresses; a used range is skipped whole.
    let mut at = first + 1;
    while at < last {
        match used.iter().find(|(a, b)| (*a..=*b).contains(&at)) {
            Some((_, b)) => at = b.checked_add(1)?,
            None => return Some(format!("{}/32", Ipv4Addr::from(at))),
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn next(addresses: Value, used: &[&str]) -> Option<String> {
        let peers: Vec<Value> = used.iter().map(|a| json!({ "allowed_ips": [a] })).collect();
        let p = json!({ "addresses": addresses, "peers": peers });
        next_address(p.as_object().unwrap(), &[])
    }

    #[test]
    fn a_client_gets_the_first_free_address() {
        let at = |s: &str| Some(s.to_owned());
        assert_eq!(next(json!(["10.0.0.1/24"]), &[]), at("10.0.0.2/32"));
        assert_eq!(
            next(json!(["10.0.0.1/24"]), &["10.0.0.2/32", "10.0.0.4/32"]),
            at("10.0.0.3/32")
        );
        // The listener's own address needn't be the first.
        assert_eq!(next(json!(["10.0.0.254/24"]), &[]), at("10.0.0.1/32"));
        // A client with a whole range.
        assert_eq!(
            next(json!(["10.0.0.1/24"]), &["10.0.0.0/25"]),
            at("10.0.0.128/32")
        );
        assert_eq!(
            next(json!(["fd00::1/64", "10.0.0.1/24"]), &["fd00::2/128"]),
            at("10.0.0.2/32")
        );
    }

    #[test]
    fn a_full_or_missing_network_has_none() {
        assert_eq!(next(json!(["10.0.0.1/30"]), &["10.0.0.2/32"]), None);
        assert_eq!(next(json!(["10.0.0.1/32"]), &[]), None);
        assert_eq!(next(json!(["fd00::1/64"]), &[]), None);
        assert_eq!(next(json!(["10.0.0.1/24"]), &["0.0.0.0/0"]), None);
        assert_eq!(next(json!([]), &[]), None);
    }

    const KEY: &str = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";

    #[test]
    fn keys_are_32_bytes_of_base64() {
        assert_eq!(canonical_key(&format!(" {KEY}\n")).as_deref(), Some(KEY));
        assert_eq!(canonical_key("c2hvcnQ="), None);
        assert_eq!(canonical_key("not a key"), None);
    }

    #[tokio::test]
    async fn renaming_keeps_the_private_key() {
        let db = Db::open_in_memory().unwrap();
        save(&db, KEY, "phone", Some("secret"), 1).await.unwrap();
        save(&db, KEY, "tablet", None, 2).await.unwrap();
        let c = all(&db).await.unwrap().remove(KEY).unwrap();
        assert_eq!(c.name, "tablet");
        assert_eq!(c.private_key.as_deref(), Some("secret"));
    }

    #[tokio::test]
    async fn prune_keeps_what_a_revision_mentions_and_what_is_new() {
        let db = Db::open_in_memory().unwrap();
        for (key, at) in [("in/rows+", 1), ("in-yaml", 1), ("gone", 1), ("new", 100)] {
            save(&db, key, "x", None, at).await.unwrap();
        }
        db.call(|c| {
            c.execute_batch(
                "INSERT INTO config_revisions (created_at, actor, message, custom_yaml, rendered_yaml, rendered_hash, managed_json, outcome) VALUES \
                 (1, 'a', '', '- k: in-yaml', '', '', '[]', 'rejected'), \
                 (1, 'a', '', '', '', '', '[{\"k\":\"in/rows+\"}]', 'applied');",
            )
        })
        .await
        .unwrap();
        prune(&db, 50).await.unwrap();
        let mut left: Vec<String> = all(&db).await.unwrap().into_keys().collect();
        left.sort();
        assert_eq!(left, ["in-yaml", "in/rows+", "new"]);
    }
}
