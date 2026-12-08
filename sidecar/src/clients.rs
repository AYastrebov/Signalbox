//! What the hub remembers about WireGuard clients (spec 32, stage 2): a name
//! and, when the hub made the key, the private key, by the peer's public key
//! (`wireguard_clients`, migration 6). The peer itself is in the config.
//!
//! A private key leaves this module only for the config builder
//! (`share.rs`); callers must not log, audit or otherwise return it.

use std::collections::HashMap;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;

use crate::db::Db;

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

#[cfg(test)]
mod tests {
    use super::*;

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
