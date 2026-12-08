//! Users (spec 31): the people who use the proxy, and what each has on every
//! listener shared with users (migration 7). They aren't in config revisions;
//! the pipeline puts them in the file it writes ([`with_users`]).
//!
//! A private key leaves this module only for the config builder (`share.rs`)
//! and for scrubbing; callers must not log, audit or otherwise return it.

use std::collections::HashSet;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::accounts::{now_secs, random_bytes};
use crate::clients::{cidr, key_of, next_address, peers, span, wireguard};
use crate::db::Db;
use crate::generate::wireguard_pair;
use crate::panel_config::managed::ManagedEntry;
use crate::panel_config::{Problem, ProblemSource};
use crate::wireguard_conf::strings;

/// How long what a user has on a listener may wait for the listener to be in
/// a revision.
const UNUSED_SECS: i64 = 24 * 60 * 60;

/// Why a user is turned off.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
#[schema(as = UserDisabled)]
pub enum Disabled {
    Admin,
    Expired,
}

impl Disabled {
    fn as_str(self) -> &'static str {
        match self {
            Disabled::Admin => "admin",
            Disabled::Expired => "expired",
        }
    }

    /// A reason this binary doesn't know reads as the operator's, which
    /// nothing undoes by itself.
    fn parse(s: &str) -> Disabled {
        match s {
            "expired" => Disabled::Expired,
            _ => Disabled::Admin,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct User {
    pub id: String,
    pub name: String,
    pub note: String,
    /// `None` while enabled.
    pub disabled: Option<Disabled>,
    /// Unix seconds.
    pub expires_at: Option<i64>,
    pub created_at: i64,
}

/// What a user has on one shared listener. No `Debug`: it holds keys.
#[derive(Clone)]
pub struct Grant {
    pub user_id: String,
    pub user_name: String,
    pub enabled: bool,
    /// The listener's mark ([`ManagedEntry::users`]).
    pub template: String,
    pub public_key: String,
    pub private_key: Option<String>,
    /// Their peer, as shoes reads it.
    pub peer: Map<String, Value>,
}

impl Grant {
    pub fn addresses(&self) -> Vec<String> {
        strings(self.peer.get("allowed_ips"))
    }

    /// The secrets in it, to scrub from text.
    pub fn secrets(&self) -> impl Iterator<Item = &str> {
        let psk = self.peer.get("pre_shared_key").and_then(Value::as_str);
        self.private_key.as_deref().into_iter().chain(psk)
    }
}

/// A client of a shared listener that is becoming a user.
pub struct NewFromClient {
    pub name: String,
    pub public_key: String,
    pub private_key: Option<String>,
    pub peer: Map<String, Value>,
}

/// A random id: 16 hex characters.
pub fn new_id() -> String {
    hex::encode(random_bytes(8))
}

const USER_COLS: &str = "id, name, note, disabled, expires_at, created_at";

fn user_from_row(r: &Row<'_>) -> rusqlite::Result<User> {
    Ok(User {
        id: r.get(0)?,
        name: r.get(1)?,
        note: r.get(2)?,
        disabled: r.get::<_, Option<String>>(3)?.map(|s| Disabled::parse(&s)),
        expires_at: r.get(4)?,
        created_at: r.get(5)?,
    })
}

/// Every user, oldest first.
pub async fn all(db: &Db) -> anyhow::Result<Vec<User>> {
    db.call(|c| {
        c.prepare(&format!("SELECT {USER_COLS} FROM users ORDER BY rowid"))?
            .query_map([], user_from_row)?
            .collect()
    })
    .await
}

pub async fn get(db: &Db, id: &str) -> anyhow::Result<Option<User>> {
    let id = id.to_owned();
    db.call(move |c| {
        c.query_row(
            &format!("SELECT {USER_COLS} FROM users WHERE id = ?1"),
            [id],
            user_from_row,
        )
        .optional()
    })
    .await
}

fn insert(c: &Connection, u: &User) -> rusqlite::Result<bool> {
    let added = c.execute(
        "INSERT OR IGNORE INTO users (id, name, note, disabled, expires_at, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            u.id,
            u.name,
            u.note,
            u.disabled.map(Disabled::as_str),
            u.expires_at,
            u.created_at
        ],
    )?;
    Ok(added > 0)
}

/// Adds a user; `false` when the name is taken.
pub async fn add(db: &Db, user: User) -> anyhow::Result<bool> {
    db.call(move |c| insert(c, &user)).await
}

/// Writes a user's name, note, state and expiry; `false` when the name is
/// another's (or there is no such user).
pub async fn update(db: &Db, u: User) -> anyhow::Result<bool> {
    let changed = db
        .call(move |c| {
            c.execute(
                "UPDATE OR IGNORE users SET name = ?2, note = ?3, disabled = ?4, expires_at = ?5 \
                 WHERE id = ?1",
                params![
                    u.id,
                    u.name,
                    u.note,
                    u.disabled.map(Disabled::as_str),
                    u.expires_at
                ],
            )
        })
        .await?;
    Ok(changed > 0)
}

/// Remembers `user`'s keys as ones that must not come back.
fn revoke(c: &Connection, user: &str) -> rusqlite::Result<usize> {
    c.execute(
        "INSERT OR IGNORE INTO revoked_keys (public_key) \
         SELECT public_key FROM user_access WHERE user_id = ?1",
        [user],
    )
}

/// Deletes a user and revokes their keys; `false` when there is none.
pub async fn delete(db: &Db, id: &str) -> anyhow::Result<bool> {
    let id = id.to_owned();
    db.call(move |c| {
        let tx = c.transaction()?;
        revoke(&tx, &id)?;
        let gone = tx.execute("DELETE FROM users WHERE id = ?1", [&id])?;
        tx.commit()?;
        Ok(gone > 0)
    })
    .await
}

/// New keys for a user on every listener; their addresses stay.
pub async fn rotate(db: &Db, id: &str) -> anyhow::Result<()> {
    let id = id.to_owned();
    db.call(move |c| {
        let tx = c.transaction()?;
        revoke(&tx, &id)?;
        let held: Vec<(String, String)> = tx
            .prepare("SELECT template, peer FROM user_access WHERE user_id = ?1")?
            .query_map([&id], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (template, peer) in held {
            let (private, public) = wireguard_pair();
            let mut peer = parse_peer(&peer, 1)?;
            peer.insert("public_key".into(), public.clone().into());
            peer.insert("pre_shared_key".into(), pre_shared_key());
            tx.execute(
                "UPDATE user_access SET public_key = ?3, private_key = ?4, peer = ?5 \
                 WHERE user_id = ?1 AND template = ?2",
                params![id, template, public, private, Value::from(peer).to_string()],
            )?;
        }
        tx.commit()
    })
    .await
}

fn pre_shared_key() -> Value {
    STANDARD.encode(random_bytes(32)).into()
}

fn parse_peer(text: &str, column: usize) -> rusqlite::Result<Map<String, Value>> {
    serde_json::from_str(text).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(column, rusqlite::types::Type::Text, e.into())
    })
}

/// What every user has on every shared listener, oldest user first.
pub async fn grants(db: &Db) -> anyhow::Result<Vec<Grant>> {
    db.call(|c| {
        c.prepare(
            "SELECT u.id, u.name, u.disabled IS NULL, a.template, a.public_key, a.private_key, a.peer \
             FROM user_access a JOIN users u ON u.id = a.user_id ORDER BY u.rowid, a.template",
        )?
        .query_map([], |r| {
            Ok(Grant {
                user_id: r.get(0)?,
                user_name: r.get(1)?,
                enabled: r.get(2)?,
                template: r.get(3)?,
                public_key: r.get(4)?,
                private_key: r.get(5)?,
                peer: parse_peer(&r.get::<_, String>(6)?, 6)?,
            })
        })?
        .collect()
    })
    .await
}

fn insert_grant(
    c: &Connection,
    user: &str,
    template: &str,
    public_key: &str,
    private_key: Option<&str>,
    peer: &Map<String, Value>,
) -> rusqlite::Result<()> {
    c.execute(
        "INSERT INTO user_access (user_id, template, public_key, private_key, peer, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            user,
            template,
            public_key,
            private_key,
            Value::from(peer.clone()).to_string(),
            now_secs()
        ],
    )?;
    Ok(())
}

/// Gives every user a key and an address on each shared listener of `rows`
/// they have none on. One whose network is full is left out.
pub async fn grant_missing(db: &Db, rows: &[ManagedEntry]) -> anyhow::Result<()> {
    let shared: Vec<(String, Map<String, Value>)> = rows
        .iter()
        .filter_map(|r| Some((r.users.clone()?, wireguard(&r.entry)?.clone())))
        .collect();
    if shared.is_empty() {
        return Ok(());
    }
    db.call(move |c| {
        let tx = c.transaction()?;
        for (template, protocol) in &shared {
            let mut taken: Vec<String> = Vec::new();
            for peer in tx
                .prepare("SELECT peer FROM user_access WHERE template = ?1")?
                .query_map([template], |r| r.get::<_, String>(0))?
            {
                taken.extend(strings(parse_peer(&peer?, 0)?.get("allowed_ips")));
            }
            let missing: Vec<String> = tx
                .prepare(
                    "SELECT id FROM users WHERE NOT EXISTS (SELECT 1 FROM user_access \
                     WHERE user_id = users.id AND template = ?1) ORDER BY rowid",
                )?
                .query_map([template], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            for user in missing {
                let Some(address) = next_address(protocol, &taken) else {
                    break;
                };
                let (private, public) = wireguard_pair();
                let mut peer = Map::new();
                peer.insert("public_key".into(), public.clone().into());
                peer.insert("pre_shared_key".into(), pre_shared_key());
                peer.insert("allowed_ips".into(), json!([address]));
                insert_grant(&tx, &user, template, &public, Some(&private), &peer)?;
                taken.push(address);
            }
        }
        tx.commit()
    })
    .await
}

/// Makes users of a listener's clients, each with the keys and the peer it
/// has there. A taken name gets a number. Returns the new users' ids.
pub async fn add_from_clients(
    db: &Db,
    template: &str,
    clients: Vec<NewFromClient>,
) -> anyhow::Result<Vec<String>> {
    let template = template.to_owned();
    db.call(move |c| {
        let tx = c.transaction()?;
        let mut ids = Vec::with_capacity(clients.len());
        for client in clients {
            let mut user = User {
                id: new_id(),
                name: client.name.clone(),
                note: String::new(),
                disabled: None,
                expires_at: None,
                created_at: now_secs(),
            };
            let mut n = 2;
            while !insert(&tx, &user)? {
                user.name = format!("{} {n}", client.name);
                n += 1;
            }
            insert_grant(
                &tx,
                &user.id,
                &template,
                &client.public_key,
                client.private_key.as_deref(),
                &client.peer,
            )?;
            ids.push(user.id);
        }
        tx.commit()?;
        Ok(ids)
    })
    .await
}

/// Takes back [`add_from_clients`]: the keys stay good, as clients'.
pub async fn forget(db: &Db, ids: Vec<String>) -> anyhow::Result<()> {
    db.call(move |c| {
        let tx = c.transaction()?;
        for id in ids {
            tx.execute("DELETE FROM users WHERE id = ?1", [id])?;
        }
        tx.commit()
    })
    .await
}

/// Turns off the users whose time is up; their names.
pub async fn expire(db: &Db, now: i64) -> anyhow::Result<Vec<String>> {
    db.call(move |c| {
        c.prepare(
            "UPDATE users SET disabled = 'expired' \
             WHERE disabled IS NULL AND expires_at <= ?1 RETURNING name",
        )?
        .query_map([now], |r| r.get(0))?
        .collect()
    })
    .await
}

/// The keys that only get in through their user: every user's, and those
/// of users who are gone.
pub async fn reserved_keys(db: &Db) -> anyhow::Result<HashSet<String>> {
    db.call(|c| {
        c.prepare("SELECT public_key FROM user_access UNION SELECT public_key FROM revoked_keys")?
            .query_map([], |r| r.get(0))?
            .collect()
    })
    .await
}

/// The key is a client's again: the operator added it as one.
pub async fn unrevoke(db: &Db, public_key: &str) -> anyhow::Result<()> {
    let key = public_key.to_owned();
    db.call(move |c| c.execute("DELETE FROM revoked_keys WHERE public_key = ?1", [key]))
        .await?;
    Ok(())
}

/// Drops what no kept revision mentions: revoked keys, and what users had on
/// listeners that are gone (but for a day, as the listener may be about to
/// be applied).
pub async fn prune(db: &Db, now: i64) -> anyhow::Result<()> {
    db.call(move |c| {
        c.execute(
            "DELETE FROM revoked_keys WHERE NOT EXISTS (SELECT 1 FROM config_revisions \
             WHERE instr(managed_json, public_key) > 0 OR instr(custom_yaml, public_key) > 0)",
            [],
        )?;
        c.execute(
            "DELETE FROM user_access WHERE created_at < ?1 AND NOT EXISTS \
             (SELECT 1 FROM config_revisions WHERE instr(managed_json, template) > 0)",
            [now - UNUSED_SECS],
        )
    })
    .await?;
    Ok(())
}

/// Those of `grants` on the listener `row`, if it is shared.
fn on<'a>(row: &ManagedEntry, grants: &'a [Grant]) -> Option<Vec<&'a Grant>> {
    let template = row.users.as_ref()?;
    wireguard(&row.entry)?;
    Some(grants.iter().filter(|g| g.template == *template).collect())
}

/// `rows` as shoes gets them: each shared listener with its enabled users'
/// peers after its own. A user's key among its own peers is the user's. One
/// left with no peer at all, which shoes refuses, is off.
pub fn with_users(rows: &[ManagedEntry], grants: &[Grant]) -> Vec<ManagedEntry> {
    let mut rows = rows.to_vec();
    for row in &mut rows {
        let Some(held) = on(row, grants) else {
            continue;
        };
        let mut list: Vec<Value> = wireguard(&row.entry)
            .map_or(&[][..], peers)
            .iter()
            .filter(|p| key_of(p).is_none_or(|k| held.iter().all(|g| g.public_key != k)))
            .cloned()
            .collect();
        let enabled = held.iter().filter(|g| g.enabled);
        list.extend(enabled.map(|g| Value::from(g.peer.clone())));
        row.enabled &= !list.is_empty();
        row.entry["protocol"]["peers"] = list.into();
    }
    rows
}

/// Where a shared listener's own peer has the address of one of its users,
/// enabled or not. shoes would refuse the first without saying whose it is.
pub fn clashes(rows: &[ManagedEntry], grants: &[Grant]) -> Vec<Problem> {
    let mut out = Vec::new();
    for row in rows.iter().filter(|r| r.enabled) {
        let Some(held) = on(row, grants) else {
            continue;
        };
        for peer in wireguard(&row.entry).map_or(&[][..], peers) {
            let key = key_of(peer);
            for own in strings(peer.get("allowed_ips")) {
                let Some((a, b)) = cidr(&own).map(span) else {
                    continue;
                };
                let taken = held.iter().find(|g| {
                    Some(&g.public_key) != key.as_ref()
                        && g.addresses()
                            .iter()
                            .filter_map(|t| cidr(t).map(span))
                            .any(|(c, d)| a <= d && c <= b)
                });
                if let Some(g) = taken {
                    out.push(Problem {
                        source: ProblemSource::Rules,
                        line: None,
                        entry: None,
                        message: format!(
                            "{own} holds the address of the user {}: give the client another",
                            g.user_name
                        ),
                    });
                }
            }
        }
    }
    out
}

/// A revision's rows, to restore over `live`. Users aren't in History: a
/// reserved key doesn't come back as a client, and a listener that is there
/// now stays shared, or not, as it is.
pub fn restored(
    rows: Vec<ManagedEntry>,
    live: &[ManagedEntry],
    reserved: &HashSet<String>,
) -> Vec<ManagedEntry> {
    let mut rows = rows;
    for row in &mut rows {
        if wireguard(&row.entry).is_none() {
            continue;
        }
        let now = live.iter().find(|l| l.id == row.id);
        if let Some(now) = now.filter(|l| wireguard(&l.entry).is_some()) {
            row.users = now.users.clone();
        }
        let Some(list) = row.entry["protocol"]["peers"].as_array_mut() else {
            continue;
        };
        let before = list.len();
        list.retain(|p| key_of(p).is_none_or(|k| !reserved.contains(&k)));
        // shoes refuses a listener with no peer; a shared one may get users'.
        if list.is_empty() && before > 0 && row.users.is_none() {
            row.enabled = false;
        }
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(n: u8) -> String {
        STANDARD.encode([n; 32])
    }

    fn peer(n: u8) -> Value {
        json!({ "public_key": key(n), "allowed_ips": [format!("10.0.0.{n}/32")] })
    }

    fn listener(own: &[u8], users: Option<&str>) -> ManagedEntry {
        let peers: Vec<Value> = own.iter().map(|n| peer(*n)).collect();
        ManagedEntry {
            users: users.map(str::to_owned),
            id: 1,
            enabled: true,
            note: String::new(),
            entry: json!({
                "address": "0.0.0.0:51820",
                "protocol": { "type": "wireguard", "addresses": ["10.0.0.1/24"], "peers": peers },
            }),
        }
    }

    fn grant(n: u8, enabled: bool) -> Grant {
        Grant {
            user_id: n.to_string(),
            user_name: format!("user{n}"),
            enabled,
            template: "t".into(),
            public_key: key(n),
            private_key: None,
            peer: peer(n).as_object().unwrap().clone(),
        }
    }

    fn keys(row: &ManagedEntry) -> Vec<String> {
        wireguard(&row.entry)
            .map_or(&[][..], peers)
            .iter()
            .filter_map(key_of)
            .collect()
    }

    fn user(name: &str) -> User {
        User {
            id: new_id(),
            name: name.into(),
            note: String::new(),
            disabled: None,
            expires_at: None,
            created_at: 1,
        }
    }

    #[test]
    fn enabled_users_follow_the_listeners_own_peers() {
        let g = [grant(3, true), grant(4, false), grant(5, true)];
        let row = &with_users(&[listener(&[2], Some("t"))], &g)[0];
        assert_eq!(keys(row), [key(2), key(3), key(5)]);
        // Not shared, or shared under another mark.
        for mark in [None, Some("other")] {
            let row = &with_users(&[listener(&[2], mark)], &g)[0];
            assert_eq!(keys(row), [key(2)]);
        }
    }

    #[test]
    fn a_users_key_among_the_own_peers_is_the_users() {
        let g = [grant(2, true), grant(3, false)];
        let row = &with_users(&[listener(&[2, 3, 4], Some("t"))], &g)[0];
        assert_eq!(keys(row), [key(4), key(2)]);
    }

    #[test]
    fn a_shared_listener_with_no_peer_is_off() {
        assert!(!with_users(&[listener(&[], Some("t"))], &[])[0].enabled);
        assert!(!with_users(&[listener(&[], Some("t"))], &[grant(2, false)])[0].enabled);
        assert!(with_users(&[listener(&[], Some("t"))], &[grant(2, true)])[0].enabled);
        // Not shared: shoes says what is wrong with it.
        assert!(with_users(&[listener(&[], None)], &[])[0].enabled);
    }

    #[test]
    fn a_client_on_a_users_address_is_named() {
        let mut g = grant(9, false);
        g.peer["allowed_ips"] = json!(["10.0.0.2/32"]);
        let p = clashes(&[listener(&[2, 3], Some("t"))], std::slice::from_ref(&g));
        assert_eq!(p.len(), 1);
        assert!(p[0].message.contains("user9"), "{}", p[0].message);
        // Its own key is the user itself.
        assert!(clashes(&[listener(&[2], Some("t"))], &[grant(2, true)]).is_empty());
        assert!(clashes(&[listener(&[2], None)], &[g]).is_empty());
    }

    #[test]
    fn restoring_leaves_users_and_sharing_alone() {
        let reserved = HashSet::from([key(2)]);
        // From before it was shared, and before client 2 became a user.
        let old = vec![listener(&[2, 3], None)];
        let row = &restored(old, &[listener(&[3], Some("t"))], &reserved)[0];
        assert_eq!(row.users.as_deref(), Some("t"));
        assert_eq!(keys(row), [key(3)]);
        // No longer shared now.
        let old = vec![listener(&[3], Some("t"))];
        let row = &restored(old.clone(), &[listener(&[3], None)], &reserved)[0];
        assert_eq!(row.users, None);
        // Deleted since: it comes back as it was.
        assert_eq!(restored(old.clone(), &[], &reserved), old);
        // Only a user's key was in it, and it isn't shared.
        let row = &restored(vec![listener(&[2], None)], &[], &reserved)[0];
        assert!(!row.enabled);
    }

    #[tokio::test]
    async fn access_is_given_once_and_skips_taken_addresses() {
        let db = Db::open_in_memory().unwrap();
        for name in ["anna", "boris"] {
            assert!(add(&db, user(name)).await.unwrap());
        }
        assert!(!add(&db, user("ANNA")).await.unwrap(), "names are unique");
        let rows = [listener(&[2], Some("t"))];
        grant_missing(&db, &rows).await.unwrap();
        let first = grants(&db).await.unwrap();
        let at: Vec<_> = first.iter().map(Grant::addresses).collect();
        assert_eq!(at, [["10.0.0.3/32"], ["10.0.0.4/32"]]);
        assert!(add(&db, user("clara")).await.unwrap());
        grant_missing(&db, &rows).await.unwrap();
        let again = grants(&db).await.unwrap();
        assert_eq!(again.len(), 3);
        assert_eq!(again[0].public_key, first[0].public_key);
        assert_eq!(again[2].addresses(), ["10.0.0.5/32"]);
    }

    #[tokio::test]
    async fn rotating_keeps_the_address_and_revokes_the_key() {
        let db = Db::open_in_memory().unwrap();
        let u = user("anna");
        let id = u.id.clone();
        add(&db, u).await.unwrap();
        grant_missing(&db, &[listener(&[], Some("t"))])
            .await
            .unwrap();
        let old = grants(&db).await.unwrap().remove(0);
        rotate(&db, &id).await.unwrap();
        let new = grants(&db).await.unwrap().remove(0);
        assert_ne!(old.public_key, new.public_key);
        assert_ne!(old.peer["pre_shared_key"], new.peer["pre_shared_key"]);
        assert_eq!(new.peer["public_key"], json!(new.public_key));
        assert_eq!(old.addresses(), new.addresses());
        let reserved = reserved_keys(&db).await.unwrap();
        assert!(reserved.contains(&old.public_key) && reserved.contains(&new.public_key));
        assert!(delete(&db, &id).await.unwrap());
        assert!(!delete(&db, &id).await.unwrap());
        assert!(grants(&db).await.unwrap().is_empty());
        assert_eq!(reserved_keys(&db).await.unwrap().len(), 2);
        // No revision mentions them.
        prune(&db, now_secs()).await.unwrap();
        assert!(reserved_keys(&db).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn clients_become_users_under_free_names() {
        let db = Db::open_in_memory().unwrap();
        add(&db, user("phone")).await.unwrap();
        let client = |n: u8| NewFromClient {
            name: "phone".into(),
            public_key: key(n),
            private_key: None,
            peer: peer(n).as_object().unwrap().clone(),
        };
        let ids = add_from_clients(&db, "t", vec![client(2), client(3)])
            .await
            .unwrap();
        let names: Vec<_> = all(&db)
            .await
            .unwrap()
            .into_iter()
            .map(|u| u.name)
            .collect();
        assert_eq!(names, ["phone", "phone 2", "phone 3"]);
        forget(&db, ids).await.unwrap();
        assert_eq!(all(&db).await.unwrap().len(), 1);
        assert!(reserved_keys(&db).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn users_expire_once() {
        let db = Db::open_in_memory().unwrap();
        for (name, at) in [("past", Some(10)), ("future", Some(99)), ("never", None)] {
            let u = User {
                expires_at: at,
                ..user(name)
            };
            add(&db, u).await.unwrap();
        }
        assert_eq!(expire(&db, 10).await.unwrap(), ["past"]);
        assert!(expire(&db, 11).await.unwrap().is_empty());
        let past = all(&db).await.unwrap().remove(0);
        assert_eq!(past.disabled, Some(Disabled::Expired));
    }
}
