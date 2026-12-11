//! Users (spec 31): the people who use the proxy, and what each has on every
//! listener shared with users (migrations 7, 8, 10 and 11): a peer of a WireGuard
//! listener, and a copy or a path of any other (`user_listeners.rs`). They aren't in
//! config revisions; the pipeline puts them in the file it writes
//! ([`with_users`]).
//!
//! A private key or a user's secret leaves this module only for the config builder (`share.rs`)
//! and for scrubbing; callers must not log, audit or otherwise return it.

use std::collections::HashSet;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use rusqlite::{Connection, OptionalExtension, Row, ToSql, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::accounts::{now_secs, random_bytes};
use crate::clients::{cidr, key_of, next_address, peers, span, wireguard};
use crate::db::Db;
use crate::generate::wireguard_pair;
use crate::panel_config::managed::ManagedEntry;
use crate::panel_config::{Problem, ProblemSource};
use crate::user_listeners::{self, MAX_PATHS, Placement, Seat, Way, placement, way};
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
    Quota,
}

impl Disabled {
    fn as_str(self) -> &'static str {
        match self {
            Disabled::Admin => "admin",
            Disabled::Expired => "expired",
            Disabled::Quota => "quota",
        }
    }

    /// A reason this binary doesn't know reads as the operator's, which
    /// nothing undoes by itself.
    fn parse(s: &str) -> Disabled {
        match s {
            "expired" => Disabled::Expired,
            "quota" => Disabled::Quota,
            _ => Disabled::Admin,
        }
    }
}

const DAY: i64 = 24 * 60 * 60;

/// How often a quota starts again: at midnight UTC, of Mondays when weekly
/// and of the 1st when monthly.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
#[schema(as = QuotaReset)]
pub enum Reset {
    Daily,
    Weekly,
    Monthly,
}

impl Reset {
    const ALL: [Reset; 3] = [Reset::Daily, Reset::Weekly, Reset::Monthly];

    fn as_str(self) -> &'static str {
        match self {
            Reset::Daily => "daily",
            Reset::Weekly => "weekly",
            Reset::Monthly => "monthly",
        }
    }

    pub fn parse(s: &str) -> Option<Reset> {
        Reset::ALL.into_iter().find(|r| r.as_str() == s)
    }

    /// When the day, week or month that `now` is in began, and when it ends.
    pub fn cycle(self, now: i64) -> (i64, i64) {
        let day = now.div_euclid(DAY);
        let (first, next) = match self {
            Reset::Daily => (day, day + 1),
            Reset::Weekly => {
                // Day 0 was a Thursday.
                let monday = day - (day + 3).rem_euclid(7);
                (monday, monday + 7)
            }
            Reset::Monthly => {
                let (of_month, length) = month(day);
                let first = day - of_month;
                (first, first + length)
            }
        };
        (first * DAY, next * DAY)
    }
}

/// Which day of its month, from 0, the day `day` after 1970-01-01 is, and how
/// many the month has.
fn month(day: i64) -> (i64, i64) {
    let (mut year, mut left) = (1970, day.max(0));
    loop {
        let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
        let february = if leap { 29 } else { 28 };
        for length in [31, february, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] {
            if left < length {
                return (left, length);
            }
            left -= length;
        }
        year += 1;
    }
}

/// How much a user may move, up and down together.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Quota {
    pub bytes: u64,
    /// `None` for never.
    pub reset: Option<Reset>,
    pub used: u64,
    /// Since when `used` counts, in Unix seconds.
    pub since: i64,
}

impl Quota {
    /// What is used of it at `now`.
    pub fn used_at(&self, now: i64) -> u64 {
        match self.reset {
            Some(r) if self.since < r.cycle(now).0 => 0,
            _ => self.used,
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
    /// The marks of the listeners they have; `None` for every one.
    pub access: Option<Vec<String>>,
    /// `None` for no limit.
    pub quota: Option<Quota>,
}

impl User {
    /// Whether nothing of their quota is left at `now`.
    pub fn is_over(&self, now: i64) -> bool {
        self.quota
            .as_ref()
            .is_some_and(|q| q.used_at(now) >= q.bytes)
    }
}

/// What a user has on one shared WireGuard listener. No `Debug`: it holds keys.
#[derive(Clone)]
pub struct Grant {
    pub user_id: String,
    pub user_name: String,
    /// The user is on.
    pub enabled: bool,
    /// Their access isn't narrowed to other listeners.
    pub allowed: bool,
    /// The listener's mark ([`ManagedEntry::users`]).
    pub template: String,
    pub public_key: String,
    pub private_key: Option<String>,
    /// Their peer, as shoes reads it.
    pub peer: Map<String, Value>,
}

/// What users have: on WireGuard listeners, and on others.
#[derive(Clone, Default)]
pub struct Access {
    pub peers: Vec<Grant>,
    pub seats: Vec<Seat>,
}

impl Access {
    /// How many users can use `row` now; `None` if it isn't shared.
    pub fn running_on(&self, row: &ManagedEntry) -> Option<usize> {
        let template = row.users.as_ref()?;
        let mut seats = self.seats.iter();
        let mut on = |has: &dyn Fn(&Seat) -> bool| {
            let seats = seats.by_ref();
            seats
                .filter(|s| s.template == *template && s.runs() && has(s))
                .count()
        };
        Some(match way(row) {
            Some(Way::Peers) => {
                let peers = self.peers.iter();
                peers
                    .filter(|g| g.template == *template && g.runs())
                    .count()
            }
            Some(Way::Ports(ports)) => on(&|s| ports.port(s.slot).is_some()),
            Some(Way::Paths) => on(&|_| true),
            None => 0,
        })
    }
}

impl Grant {
    pub fn runs(&self) -> bool {
        self.enabled && self.allowed
    }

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

const USER_COLS: &str = "id, name, note, disabled, expires_at, created_at, access, \
                         quota, quota_reset, quota_used, quota_since";

/// Whether the user `u` has the listener `t`, in SQL.
fn has_access(u: &str, t: &str) -> String {
    format!(
        "({u}.access IS NULL OR EXISTS (SELECT 1 FROM json_each({u}.access) WHERE value = {t}))"
    )
}

fn new_secret() -> Vec<u8> {
    random_bytes(32).to_vec()
}

fn user_from_row(r: &Row<'_>) -> rusqlite::Result<User> {
    Ok(User {
        id: r.get(0)?,
        name: r.get(1)?,
        note: r.get(2)?,
        disabled: r.get::<_, Option<String>>(3)?.map(|s| Disabled::parse(&s)),
        expires_at: r.get(4)?,
        created_at: r.get(5)?,
        access: r
            .get::<_, Option<String>>(6)?
            .map(|s| serde_json::from_str(&s).unwrap_or_default()),
        quota: match r.get::<_, Option<i64>>(7)? {
            Some(bytes) => Some(Quota {
                bytes: bytes as u64,
                reset: r
                    .get::<_, Option<String>>(8)?
                    .and_then(|s| Reset::parse(&s)),
                used: r.get::<_, i64>(9)? as u64,
                since: r.get(10)?,
            }),
            None => None,
        },
    })
}

/// The columns of a quota, but for what is used of it.
fn quota_columns(u: &User) -> (Option<i64>, Option<&'static str>, i64) {
    match &u.quota {
        Some(q) => (Some(q.bytes as i64), q.reset.map(Reset::as_str), q.since),
        None => (None, None, 0),
    }
}

fn access_json(u: &User) -> Option<String> {
    u.access.as_ref().map(|list| json!(list).to_string())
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
    let (quota, reset, since) = quota_columns(u);
    let added = c.execute(
        "INSERT OR IGNORE INTO users (id, name, note, disabled, expires_at, created_at, access, secret, \
         quota, quota_reset, quota_since) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            u.id,
            u.name,
            u.note,
            u.disabled.map(Disabled::as_str),
            u.expires_at,
            u.created_at,
            access_json(u),
            new_secret(),
            quota,
            reset,
            since
        ],
    )?;
    Ok(added > 0)
}

/// Adds a user; `false` when the name is taken.
pub async fn add(db: &Db, user: User) -> anyhow::Result<bool> {
    db.call(move |c| insert(c, &user)).await
}

fn write(c: &Connection, u: &User) -> rusqlite::Result<bool> {
    let (quota, reset, since) = quota_columns(u);
    // What is used of a quota is counted meanwhile (`spend`), so it isn't
    // written; a new quota has none used.
    let changed = c.execute(
        "UPDATE OR IGNORE users SET name = ?2, note = ?3, disabled = ?4, expires_at = ?5, \
         access = ?6, quota = ?7, quota_reset = ?8, \
         quota_used = CASE WHEN quota IS NULL THEN 0 ELSE quota_used END, \
         quota_since = CASE WHEN quota IS NULL THEN ?9 ELSE quota_since END \
         WHERE id = ?1",
        params![
            u.id,
            u.name,
            u.note,
            u.disabled.map(Disabled::as_str),
            u.expires_at,
            access_json(u),
            quota,
            reset,
            since
        ],
    )?;
    Ok(changed > 0)
}

/// Writes a user's name, note, state, expiry, access and quota; `false` when
/// the name is another's (or there is no such user).
pub async fn update(db: &Db, u: User) -> anyhow::Result<bool> {
    db.call(move |c| write(c, &u)).await
}

/// What [`update_all`] does to several users at once.
#[derive(Debug, Default)]
pub struct Batch {
    /// Written as [`update`] does.
    pub changed: Vec<User>,
    /// The ids of those of them whose quota starts again.
    pub restarted: Vec<String>,
    /// The ids of those to delete.
    pub gone: Vec<String>,
}

/// All of it, or none.
pub async fn update_all(db: &Db, batch: Batch, now: i64) -> anyhow::Result<()> {
    db.call(move |c| {
        let tx = c.transaction()?;
        for u in &batch.changed {
            write(&tx, u)?;
        }
        for id in &batch.restarted {
            tx.execute(
                "UPDATE users SET quota_used = 0, quota_since = ?2 WHERE id = ?1",
                params![id, now],
            )?;
        }
        for id in &batch.gone {
            remove(&tx, id)?;
        }
        tx.commit()
    })
    .await
}

/// Remembers `user`'s keys as ones that must not come back.
fn revoke(c: &Connection, user: &str) -> rusqlite::Result<usize> {
    c.execute(
        "INSERT OR IGNORE INTO revoked_keys (public_key) \
         SELECT public_key FROM user_access WHERE user_id = ?1",
        [user],
    )
}

fn remove(c: &Connection, id: &str) -> rusqlite::Result<bool> {
    revoke(c, id)?;
    Ok(c.execute("DELETE FROM users WHERE id = ?1", [id])? > 0)
}

/// Deletes a user and revokes their keys; `false` when there is none.
pub async fn delete(db: &Db, id: &str) -> anyhow::Result<bool> {
    let id = id.to_owned();
    db.call(move |c| {
        let tx = c.transaction()?;
        let gone = remove(&tx, &id)?;
        tx.commit()?;
        Ok(gone)
    })
    .await
}

/// Starts the quotas again whose day, week or month is over.
pub fn start_cycles(c: &Connection, now: i64) -> rusqlite::Result<()> {
    for reset in Reset::ALL {
        c.execute(
            "UPDATE users SET quota_used = 0, quota_since = ?2 \
             WHERE quota_reset = ?1 AND quota_since < ?2",
            params![reset.as_str(), reset.cycle(now).0],
        )?;
    }
    Ok(())
}

/// Takes `bytes` off what is left of a user's quota, if they have one.
pub fn spend(c: &Connection, id: &str, bytes: u64) -> rusqlite::Result<()> {
    c.execute(
        "UPDATE users SET quota_used = quota_used + ?2 WHERE id = ?1 AND quota IS NOT NULL",
        params![id, bytes as i64],
    )?;
    Ok(())
}

/// Whether anyone is on whose quota is used up.
pub async fn any_over(db: &Db) -> anyhow::Result<bool> {
    db.call(|c| {
        c.query_row(
            "SELECT EXISTS (SELECT 1 FROM users WHERE disabled IS NULL AND quota_used >= quota)",
            [],
            |r| r.get(0),
        )
    })
    .await
}

/// New keys and credentials for a user on every listener of `rows`; their
/// addresses and ports stay. On a listener with a path each they need another
/// position: what came in by the old one is to be ended.
pub async fn rotate(db: &Db, id: &str, rows: &[ManagedEntry]) -> anyhow::Result<()> {
    let id = id.to_owned();
    let rows = rows.iter().filter(|r| way(r) == Some(Way::Paths));
    let pathed: Vec<String> = rows.filter_map(|r| r.users.clone()).collect();
    db.call(move |c| {
        let tx = c.transaction()?;
        revoke(&tx, &id)?;
        tx.execute(
            "UPDATE users SET secret = ?2 WHERE id = ?1",
            params![id, new_secret()],
        )?;
        for template in pathed {
            tx.execute(
                "DELETE FROM user_slots WHERE user_id = ?1 AND template = ?2",
                params![id, template],
            )?;
        }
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
pub async fn access(db: &Db) -> anyhow::Result<Access> {
    db.call(|c| {
        let peers = c
            .prepare(&format!(
                "SELECT u.id, u.name, u.disabled IS NULL, {}, a.template, a.public_key, \
                 a.private_key, a.peer \
                 FROM user_access a JOIN users u ON u.id = a.user_id ORDER BY u.rowid, a.template",
                has_access("u", "a.template")
            ))?
            .query_map([], |r| {
                Ok(Grant {
                    user_id: r.get(0)?,
                    user_name: r.get(1)?,
                    enabled: r.get(2)?,
                    allowed: r.get(3)?,
                    template: r.get(4)?,
                    public_key: r.get(5)?,
                    private_key: r.get(6)?,
                    peer: parse_peer(&r.get::<_, String>(7)?, 7)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        let seats = c
            .prepare(&format!(
                "SELECT u.id, u.name, u.disabled IS NULL, {}, s.template, s.slot, u.secret \
                 FROM user_slots s JOIN users u ON u.id = s.user_id ORDER BY u.rowid, s.template",
                has_access("u", "s.template")
            ))?
            .query_map([], |r| {
                Ok(Seat {
                    user_id: r.get(0)?,
                    user_name: r.get(1)?,
                    enabled: r.get(2)?,
                    allowed: r.get(3)?,
                    template: r.get(4)?,
                    slot: r.get(5)?,
                    secret: r.get(6)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Access { peers, seats })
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

/// Gives every user what they lack on each shared listener of `rows` that
/// they have: a key and an address, a port, or a position among the paths. One
/// for whom there is none left goes without.
pub async fn grant_missing(db: &Db, rows: &[ManagedEntry]) -> anyhow::Result<()> {
    let peers: Vec<(String, Map<String, Value>)> = rows
        .iter()
        .filter_map(|r| Some((r.users.clone()?, wireguard(&r.entry)?.clone())))
        .collect();
    let seated: Vec<(String, Seats)> = rows
        .iter()
        .filter_map(|r| {
            let seats = match way(r)? {
                Way::Peers => return None,
                Way::Ports(ports) => Seats {
                    count: ports.count(),
                    free: user_listeners::free_slots(r, ports, rows),
                    again: true,
                },
                Way::Paths => Seats {
                    count: MAX_PATHS,
                    free: (0..MAX_PATHS).collect(),
                    again: false,
                },
            };
            Some((r.users.clone()?, seats))
        })
        .collect();
    if peers.is_empty() && seated.is_empty() {
        return Ok(());
    }
    db.call(move |c| {
        let tx = c.transaction()?;
        for (template, protocol) in &peers {
            grant_peers(&tx, template, protocol)?;
        }
        for (template, seats) in &seated {
            grant_slots(&tx, template, seats)?;
        }
        tx.commit()
    })
    .await
}

/// The users who have the listener `template` but nothing on it in `table`,
/// oldest first.
fn without(c: &Connection, template: &str, table: &str) -> rusqlite::Result<Vec<String>> {
    c.prepare(&format!(
        "SELECT id FROM users WHERE {} AND NOT EXISTS (SELECT 1 FROM {table} \
         WHERE user_id = users.id AND template = ?1) ORDER BY rowid",
        has_access("users", "?1")
    ))?
    .query_map([template], |r| r.get(0))?
    .collect()
}

fn grant_peers(
    c: &Connection,
    template: &str,
    protocol: &Map<String, Value>,
) -> rusqlite::Result<()> {
    let mut taken: Vec<String> = Vec::new();
    for peer in c
        .prepare("SELECT peer FROM user_access WHERE template = ?1")?
        .query_map([template], |r| r.get::<_, String>(0))?
    {
        taken.extend(strings(parse_peer(&peer?, 0)?.get("allowed_ips")));
    }
    for user in without(c, template, "user_access")? {
        let Some(address) = next_address(protocol, &taken) else {
            break;
        };
        let (private, public) = wireguard_pair();
        let mut peer = Map::new();
        peer.insert("public_key".into(), public.clone().into());
        peer.insert("pre_shared_key".into(), pre_shared_key());
        peer.insert("allowed_ips".into(), json!([address]));
        insert_grant(c, &user, template, &public, Some(&private), &peer)?;
        taken.push(address);
    }
    Ok(())
}

/// The slots of a shared listener.
struct Seats {
    count: u16,
    /// Those that nothing else needs.
    free: Vec<u16>,
    /// Whether one that was someone's can be another's right away.
    again: bool,
}

fn grant_slots(c: &Connection, template: &str, seats: &Seats) -> rusqlite::Result<()> {
    // Past the end of ports made fewer: they get another.
    c.execute(
        "DELETE FROM user_slots WHERE template = ?1 AND slot >= ?2",
        params![template, seats.count],
    )?;
    let taken: HashSet<u16> = c
        .prepare(
            "SELECT slot FROM user_slots WHERE template = ?1 \
             UNION SELECT slot FROM retired_slots WHERE template = ?1 AND NOT ?2",
        )?
        .query_map(params![template, seats.again], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut free = seats.free.iter().filter(|n| !taken.contains(n));
    for user in without(c, template, "user_slots")? {
        let Some(slot) = free.next() else { break };
        c.execute(
            "INSERT INTO user_slots (user_id, template, slot, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![user, template, slot, now_secs()],
        )?;
    }
    Ok(())
}

/// Lets the slots of users who are gone be others' again: shoes is about to
/// start, so it has no connections of theirs.
pub async fn reuse_slots(db: &Db) -> anyhow::Result<()> {
    db.call(|c| c.execute("DELETE FROM retired_slots", []))
        .await?;
    Ok(())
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
                access: None,
                quota: None,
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

/// The names of the users whom [`limit`] turned off or on.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Limited {
    pub expired: Vec<String>,
    pub over_quota: Vec<String>,
    pub back: Vec<String>,
}

/// Turns off the users whose time is up or whose quota is used up, and on
/// those whose quota isn't any more.
pub async fn limit(db: &Db, now: i64) -> anyhow::Result<Limited> {
    db.call(move |c| {
        let tx = c.transaction()?;
        start_cycles(&tx, now)?;
        let names = |sql: &str, p: &[&dyn ToSql]| -> rusqlite::Result<Vec<String>> {
            tx.prepare(sql)?.query_map(p, |r| r.get(0))?.collect()
        };
        // Whoever's time is up too stays off for that.
        let expired = names(
            "UPDATE users SET disabled = 'expired' WHERE expires_at <= ?1 \
             AND (disabled IS NULL OR disabled = 'quota') RETURNING name",
            &[&now],
        )?;
        let back = names(
            "UPDATE users SET disabled = NULL WHERE disabled = 'quota' \
             AND (quota IS NULL OR quota_used < quota) RETURNING name",
            &[],
        )?;
        let over_quota = names(
            "UPDATE users SET disabled = 'quota' WHERE disabled IS NULL \
             AND quota_used >= quota RETURNING name",
            &[],
        )?;
        tx.commit()?;
        Ok(Limited {
            expired,
            over_quota,
            back,
        })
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
        for table in ["user_access", "user_slots"] {
            c.execute(
                &format!(
                    "DELETE FROM {table} WHERE created_at < ?1 AND NOT EXISTS \
                     (SELECT 1 FROM config_revisions WHERE instr(managed_json, template) > 0)"
                ),
                [now - UNUSED_SECS],
            )?;
        }
        Ok(())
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

/// `rows` as shoes gets them. A shared WireGuard listener has its users' peers
/// after its own; a user's key among its own peers is the user's, and with no
/// peer at all, which shoes refuses, it is off. One with a path each has its
/// users' targets, and is off without any. Any other shared listener is off,
/// and its users' copies follow the rows.
pub fn with_users(rows: &[ManagedEntry], access: &Access) -> Vec<ManagedEntry> {
    let mut rows = rows.to_vec();
    let mut copies = Vec::new();
    for row in &mut rows {
        match way(row) {
            Some(Way::Ports(ports)) => {
                copies.extend(user_listeners::copies(row, ports, &access.seats));
                row.enabled = false;
                continue;
            }
            Some(Way::Paths) => {
                match user_listeners::with_paths(row, &access.seats) {
                    Some(entry) => row.entry = entry,
                    None => row.enabled = false,
                }
                continue;
            }
            Some(Way::Peers) | None => {}
        }
        let Some(held) = on(row, &access.peers) else {
            continue;
        };
        let mut list: Vec<Value> = wireguard(&row.entry)
            .map_or(&[][..], peers)
            .iter()
            .filter(|p| key_of(p).is_none_or(|k| held.iter().all(|g| g.public_key != k)))
            .cloned()
            .collect();
        let running = held.iter().filter(|g| g.runs());
        list.extend(running.map(|g| Value::from(g.peer.clone())));
        row.enabled &= !list.is_empty();
        row.entry["protocol"]["peers"] = list.into();
    }
    rows.extend(copies);
    rows
}

/// Where a shared listener's own peer has the address of one of its users,
/// enabled or not. shoes would refuse the first without saying whose it is.
pub fn clashes(rows: &[ManagedEntry], access: &Access) -> Vec<Problem> {
    let mut out = Vec::new();
    for row in rows.iter().filter(|r| r.enabled) {
        let Some(held) = on(row, &access.peers) else {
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
        let Ok(how) = placement(&row.entry) else {
            continue;
        };
        let now = live.iter().find(|l| l.id == row.id);
        if let Some(now) = now.filter(|l| placement(&l.entry) == Ok(how)) {
            let mut as_now = row.clone();
            as_now.users = now.users.clone();
            as_now.user_ports = now.user_ports;
            // One path-shared now may not have been able to be.
            if way(&as_now) == way(now) {
                *row = as_now;
            }
        }
        if how != Placement::Peer {
            continue;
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
    use crate::panel_config::managed::UserPorts;

    fn key(n: u8) -> String {
        STANDARD.encode([n; 32])
    }

    fn peer(n: u8) -> Value {
        json!({ "public_key": key(n), "allowed_ips": [format!("10.0.0.{n}/32")] })
    }

    fn listener(own: &[u8], users: Option<&str>) -> ManagedEntry {
        let peers: Vec<Value> = own.iter().map(|n| peer(*n)).collect();
        ManagedEntry {
            user_ports: None,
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
            allowed: true,
            template: "t".into(),
            public_key: key(n),
            private_key: None,
            peer: peer(n).as_object().unwrap().clone(),
        }
    }

    fn peers_of(g: &[Grant]) -> Access {
        Access {
            peers: g.to_vec(),
            seats: Vec::new(),
        }
    }

    /// [`super::with_users`], of WireGuard listeners.
    fn with_users(rows: &[ManagedEntry], g: &[Grant]) -> Vec<ManagedEntry> {
        super::with_users(rows, &peers_of(g))
    }

    fn clashes(rows: &[ManagedEntry], g: &[Grant]) -> Vec<Problem> {
        super::clashes(rows, &peers_of(g))
    }

    async fn grants(db: &Db) -> anyhow::Result<Vec<Grant>> {
        Ok(access(db).await?.peers)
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
            access: None,
            quota: None,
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
        rotate(&db, &id, &[]).await.unwrap();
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
        assert_eq!(limit(&db, 10).await.unwrap().expired, ["past"]);
        assert_eq!(limit(&db, 11).await.unwrap(), Limited::default());
        let past = all(&db).await.unwrap().remove(0);
        assert_eq!(past.disabled, Some(Disabled::Expired));
    }

    /// Noon of 2026-12-08, a Tuesday.
    const NOON: i64 = 1_796_731_200;

    #[test]
    fn cycles_begin_at_midnight() {
        let midnight = NOON - DAY / 2;
        let cycle = |r: Reset, now| r.cycle(now);
        assert_eq!(cycle(Reset::Daily, NOON), (midnight, midnight + DAY));
        assert_eq!(cycle(Reset::Daily, midnight), (midnight, midnight + DAY));
        assert_eq!(cycle(Reset::Daily, midnight - 1).1, midnight);
        let monday = midnight - DAY;
        for now in [monday, NOON, monday + 7 * DAY - 1] {
            assert_eq!(cycle(Reset::Weekly, now), (monday, monday + 7 * DAY));
        }
        let first = midnight - 7 * DAY;
        for now in [first, NOON, first + 31 * DAY - 1] {
            assert_eq!(cycle(Reset::Monthly, now), (first, first + 31 * DAY));
        }
        // 2028-02-29, 2100-02-28 and 2000-02-29, all at noon.
        for (now, days) in [(1_835_438_400, 29), (4_107_499_200, 28), (951_825_600, 29)] {
            let (began, ends) = cycle(Reset::Monthly, now);
            assert_eq!((ends - began) / DAY, days);
            assert_eq!(ends - now, DAY / 2);
        }
    }

    fn with_quota(name: &str, bytes: u64, reset: Option<Reset>) -> User {
        let (used, since) = (0, NOON);
        User {
            quota: Some(Quota {
                bytes,
                reset,
                used,
                since,
            }),
            ..user(name)
        }
    }

    async fn move_bytes(db: &Db, user: &User, bytes: u64) {
        let id = user.id.clone();
        db.call(move |c| spend(c, &id, bytes)).await.unwrap();
    }

    #[tokio::test]
    async fn a_used_up_quota_turns_off_until_the_next_cycle() {
        let db = Db::open_in_memory().unwrap();
        let daily = with_quota("daily", 100, Some(Reset::Daily));
        let once = with_quota("once", 100, None);
        let off = User {
            disabled: Some(Disabled::Admin),
            ..with_quota("off", 100, Some(Reset::Daily))
        };
        let ending = User {
            expires_at: Some(NOON + 60),
            ..with_quota("ending", 100, Some(Reset::Daily))
        };
        let free = user("free");
        let everyone = [&daily, &once, &off, &ending, &free];
        for u in everyone {
            assert!(add(&db, u.clone()).await.unwrap());
            move_bytes(&db, u, 99).await;
        }
        assert_eq!(limit(&db, NOON).await.unwrap(), Limited::default());
        assert!(!any_over(&db).await.unwrap());
        for u in everyone {
            move_bytes(&db, u, 1).await;
        }
        assert!(any_over(&db).await.unwrap());
        let over = limit(&db, NOON).await.unwrap();
        assert_eq!(over.over_quota, ["daily", "once", "ending"]);
        assert!(!any_over(&db).await.unwrap());
        assert_eq!(limit(&db, NOON + 1).await.unwrap(), Limited::default());
        assert!(all(&db).await.unwrap()[0].is_over(NOON));
        assert!(!all(&db).await.unwrap()[0].is_over(NOON + DAY));

        // The next day.
        let next = limit(&db, NOON + DAY).await.unwrap();
        assert_eq!(next.back, ["daily"]);
        assert_eq!(next.expired, ["ending"]);
        assert!(next.over_quota.is_empty());
        let now: Vec<_> = all(&db).await.unwrap();
        let disabled: Vec<_> = now.iter().map(|u| u.disabled).collect();
        let (admin, quota, expired) = (Disabled::Admin, Disabled::Quota, Disabled::Expired);
        let want = [None, Some(quota), Some(admin), Some(expired), None];
        assert_eq!(disabled, want);
        assert_eq!(now[0].quota.as_ref().unwrap().used, 0);
        assert_eq!(now[0].quota.as_ref().unwrap().since, NOON + DAY / 2);
        assert_eq!(now[1].quota.as_ref().unwrap().used, 100);
    }

    #[tokio::test]
    async fn changing_a_quota_keeps_what_is_used_of_it() {
        let db = Db::open_in_memory().unwrap();
        let u = with_quota("u", 100, None);
        add(&db, u.clone()).await.unwrap();
        move_bytes(&db, &u, 70).await;
        let of = async || get(&db, &u.id).await.unwrap().unwrap().quota;
        // Read before the 70 were counted.
        let more = with_quota("u", 200, None).quota;
        let changed = User {
            quota: more,
            ..u.clone()
        };
        assert!(update(&db, changed).await.unwrap());
        assert_eq!(of().await.unwrap().used, 70);
        let none = User {
            quota: None,
            ..u.clone()
        };
        assert!(update(&db, none).await.unwrap());
        assert_eq!(of().await, None);
        move_bytes(&db, &u, 70).await;
        assert!(update(&db, u.clone()).await.unwrap());
        assert_eq!(of().await.unwrap().used, 0);
        move_bytes(&db, &u, 30).await;
        let batch = Batch {
            changed: vec![u.clone()],
            restarted: vec![u.id.clone()],
            ..Batch::default()
        };
        update_all(&db, batch, NOON + 5).await.unwrap();
        let q = of().await.unwrap();
        assert_eq!((q.used, q.since), (0, NOON + 5));
    }

    fn copied(id: u32, first: u16, last: u16) -> ManagedEntry {
        ManagedEntry {
            users: Some(format!("t{id}")),
            user_ports: Some(UserPorts { first, last }),
            id,
            enabled: true,
            note: String::new(),
            entry: json!({
                "name": format!("l{id}"),
                "address": "0.0.0.0:443",
                "protocol": { "type": "ss", "cipher": "aes-128-gcm", "password": "listeners" },
            }),
        }
    }

    async fn addresses(db: &Db, rows: &[ManagedEntry]) -> Vec<String> {
        grant_missing(db, rows).await.unwrap();
        let full = super::with_users(rows, &access(db).await.unwrap());
        full.iter()
            .filter(|r| r.enabled)
            .map(|r| r.entry["address"].as_str().unwrap().to_owned())
            .collect()
    }

    #[tokio::test]
    async fn ports_are_given_once_while_there_are_any() {
        let db = Db::open_in_memory().unwrap();
        let ids: Vec<String> = {
            let mut ids = Vec::new();
            for name in ["anna", "boris", "clara"] {
                let u = user(name);
                ids.push(u.id.clone());
                add(&db, u).await.unwrap();
            }
            ids
        };
        // Two ports for three people.
        let at = addresses(&db, &[copied(1, 500, 501)]).await;
        assert_eq!(at, ["0.0.0.0:500", "0.0.0.0:501"]);
        // Other ports: each keeps their place among them.
        delete(&db, &ids[0]).await.unwrap();
        let at = addresses(&db, &[copied(1, 600, 609)]).await;
        assert_eq!(at, ["0.0.0.0:601", "0.0.0.0:600"], "boris, then clara");
        // Fewer: who is past the end moves.
        let d = user("dora");
        add(&db, d.clone()).await.unwrap();
        delete(&db, &ids[1]).await.unwrap();
        let at = addresses(&db, &[copied(1, 600, 609)]).await;
        assert_eq!(at, ["0.0.0.0:600", "0.0.0.0:601"]);
        delete(&db, &ids[2]).await.unwrap();
        assert_eq!(
            addresses(&db, &[copied(1, 700, 700)]).await,
            ["0.0.0.0:700"]
        );
        // The listener itself doesn't run, and no one's copy does while off.
        update(
            &db,
            User {
                disabled: Some(Disabled::Admin),
                ..d
            },
        )
        .await
        .unwrap();
        assert!(addresses(&db, &[copied(1, 700, 700)]).await.is_empty());
    }

    #[tokio::test]
    async fn access_can_be_narrowed() {
        let db = Db::open_in_memory().unwrap();
        let mut anna = User {
            access: Some(vec!["t2".into()]),
            ..user("anna")
        };
        add(&db, anna.clone()).await.unwrap();
        add(&db, user("boris")).await.unwrap();
        assert_eq!(all(&db).await.unwrap()[0].access, anna.access);
        let rows = [copied(1, 500, 509), copied(2, 600, 609)];
        assert_eq!(
            addresses(&db, &rows).await,
            ["0.0.0.0:500", "0.0.0.0:600", "0.0.0.0:601"]
        );
        // To the other: what they had here is kept for them.
        anna.access = Some(vec!["t1".into()]);
        update(&db, anna.clone()).await.unwrap();
        assert_eq!(
            addresses(&db, &rows).await,
            ["0.0.0.0:501", "0.0.0.0:500", "0.0.0.0:601"]
        );
        let a = access(&db).await.unwrap();
        assert_eq!(a.running_on(&rows[1]), Some(1));
        assert_eq!(a.seats.iter().filter(|s| s.template == "t2").count(), 2);
        // A WireGuard key as well.
        grant_missing(&db, &[listener(&[2], Some("t"))])
            .await
            .unwrap();
        let g = grants(&db).await.unwrap();
        assert_eq!(g.len(), 1);
        assert_eq!(g[0].user_name, "boris");
    }

    #[tokio::test]
    async fn rotating_changes_every_credential_and_the_name() {
        let db = Db::open_in_memory().unwrap();
        let u = user("anna");
        add(&db, u.clone()).await.unwrap();
        let rows = [copied(1, 500, 509)];
        grant_missing(&db, &rows).await.unwrap();
        let of = |a: &Access| super::with_users(&rows, a)[1].entry.clone();
        let old = of(&access(&db).await.unwrap());
        assert_eq!(old, of(&access(&db).await.unwrap()));
        assert_ne!(old["protocol"]["password"], "listeners");
        rotate(&db, &u.id, &[]).await.unwrap();
        let new = of(&access(&db).await.unwrap());
        assert_eq!(old["address"], new["address"]);
        for at in ["/name", "/protocol/password"] {
            assert_ne!(old.pointer(at), new.pointer(at), "{at}");
        }
    }

    #[test]
    fn restoring_leaves_the_sharing_of_copied_listeners_alone() {
        let none = HashSet::new();
        let shared = copied(1, 500, 509);
        let unshared = ManagedEntry {
            users: None,
            user_ports: None,
            ..shared.clone()
        };
        let one = |old: &ManagedEntry, live: &[ManagedEntry]| {
            restored(vec![old.clone()], live, &none).remove(0)
        };
        assert_eq!(one(&unshared, std::slice::from_ref(&shared)), shared);
        assert_eq!(one(&shared, std::slice::from_ref(&unshared)), unshared);
        assert_eq!(one(&shared, &[]), shared);
        let moved = copied(1, 900, 909);
        assert_eq!(one(&moved, std::slice::from_ref(&shared)), shared);
    }

    fn pathed() -> ManagedEntry {
        let target = json!({ "protocol": { "type": "vless", "user_id": "listeners" } });
        let mut row = ManagedEntry {
            user_ports: None,
            ..copied(1, 0, 0)
        };
        row.entry["protocol"] = json!({ "type": "websocket", "targets": [target] });
        row
    }

    /// Each user's position, by name.
    async fn positions(db: &Db) -> Vec<(String, u16)> {
        let seats = access(db).await.unwrap().seats;
        seats.into_iter().map(|s| (s.user_name, s.slot)).collect()
    }

    #[tokio::test]
    async fn a_path_is_at_a_position_nobody_had() {
        let db = Db::open_in_memory().unwrap();
        let users = ["anna", "boris", "clara"].map(user);
        for u in &users {
            add(&db, u.clone()).await.unwrap();
        }
        let rows = [pathed()];
        grant_missing(&db, &rows).await.unwrap();
        let at = |list: &[(&str, u16)]| -> Vec<(String, u16)> {
            list.iter().map(|(u, n)| ((*u).to_owned(), *n)).collect()
        };
        let want = at(&[("anna", 0), ("boris", 1), ("clara", 2)]);
        assert_eq!(positions(&db).await, want);
        let a = access(&db).await.unwrap();
        assert_eq!(a.running_on(&rows[0]), Some(3));
        let row = &super::with_users(&rows, &a)[0];
        assert!(row.enabled && row.users.is_some());

        // Gone, and with new credentials: neither place is anyone's.
        delete(&db, &users[1].id).await.unwrap();
        rotate(&db, &users[0].id, &rows).await.unwrap();
        add(&db, user("dora")).await.unwrap();
        grant_missing(&db, &rows).await.unwrap();
        let want = at(&[("anna", 3), ("clara", 2), ("dora", 4)]);
        assert_eq!(positions(&db).await, want);
        // Until shoes starts again.
        reuse_slots(&db).await.unwrap();
        add(&db, user("emma")).await.unwrap();
        grant_missing(&db, &rows).await.unwrap();
        assert_eq!(positions(&db).await[3], ("emma".to_owned(), 0));

        // With nobody to let in, it is off.
        let nobody = super::with_users(&rows, &Access::default());
        assert!(!nobody[0].enabled);
    }

    #[test]
    fn restoring_keeps_a_path_each_only_where_there_can_be_one() {
        let now = pathed();
        let mut old = ManagedEntry {
            users: None,
            ..now.clone()
        };
        let one = |old: &ManagedEntry| {
            let live = std::slice::from_ref(&now);
            restored(vec![old.clone()], live, &HashSet::new()).remove(0)
        };
        assert_eq!(one(&old), now);
        let targets = old.entry["protocol"]["targets"].as_array_mut().unwrap();
        let mut second = targets[0].clone();
        second["matching_path"] = "/b".into();
        targets.push(second);
        assert_eq!(one(&old), old);
    }
}
