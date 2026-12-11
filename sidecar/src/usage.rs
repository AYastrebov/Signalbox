//! What users move (spec 31, stage 2; migration 9).
//!
//! shoes counts the bytes of each listener's scopes and of each WireGuard
//! peer, from when it started. The hub reads those totals every 10 s and
//! credits what they grew by to the user behind each: a copy's name says whose
//! it is, as do the position of a path's target and a peer's key. A shoes that isn't the fork has no such
//! totals, so nothing is counted ([`Uncounted`]).

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use rusqlite::params;
use serde::Deserialize;
use tokio::sync::oneshot;
use tokio::time::timeout;

use crate::accounts::now_secs;
use crate::clients::wireguard;
use crate::db::Db;
use crate::http::Controller;
use crate::panel_config::managed::ManagedEntry;
use crate::panel_config::store;
use crate::supervisor::Supervisor;
use crate::user_listeners::{base_name, split_name};
use crate::users::{self, Access};

const EVERY: Duration = Duration::from_secs(10);
const HOUR: i64 = 3600;
const DAY: i64 = 24 * HOUR;

/// How finely usage is kept, and for how long.
struct Kept {
    table: &'static str,
    width: i64,
    secs: i64,
}

const MINUTES: Kept = Kept {
    table: "usage_minutes",
    width: 60,
    secs: 7 * DAY,
};
const HOURS: Kept = Kept {
    table: "usage_hours",
    width: HOUR,
    secs: 366 * DAY,
};

/// Bytes: up is from the user, down is to them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Bytes {
    pub upload: u64,
    pub download: u64,
}

impl Bytes {
    pub fn add(&mut self, other: Bytes) {
        self.upload += other.upload;
        self.download += other.download;
    }

    fn since(self, before: Bytes) -> Bytes {
        Bytes {
            upload: self.upload.saturating_sub(before.upload),
            download: self.download.saturating_sub(before.download),
        }
    }
}

/// Set while shoes doesn't report the totals.
pub type Uncounted = Arc<AtomicBool>;

/// What a user moved through a shared listener.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Credit {
    pub user: String,
    /// The listener's mark; empty when it isn't known.
    pub template: String,
    pub bytes: Bytes,
}

/// Stores `credits` as of `now`, and takes them off users' quotas; those of
/// users who are gone are dropped.
pub async fn record(db: &Db, now: i64, credits: Vec<Credit>) -> anyhow::Result<()> {
    db.call(move |c| {
        let tx = c.transaction()?;
        users::start_cycles(&tx, now)?;
        for credit in &credits {
            let Bytes { upload, download } = credit.bytes;
            users::spend(&tx, &credit.user, upload.saturating_add(download))?;
        }
        for kept in [MINUTES, HOURS] {
            let mut add = tx.prepare(&format!(
                "INSERT INTO {} (user_id, bucket, template, upload, download) \
                 SELECT id, ?2, ?3, ?4, ?5 FROM users WHERE id = ?1 \
                 ON CONFLICT (user_id, bucket, template) DO UPDATE SET \
                 upload = upload + excluded.upload, download = download + excluded.download",
                kept.table
            ))?;
            let bucket = now - now.rem_euclid(kept.width);
            for Credit {
                user,
                template,
                bytes,
            } in &credits
            {
                let (up, down) = (bytes.upload as i64, bytes.download as i64);
                add.execute(params![user, bucket, template, up, down])?;
            }
        }
        tx.commit()
    })
    .await
}

/// Forgets what is too old to keep.
pub async fn prune(db: &Db, now: i64) -> anyhow::Result<()> {
    db.call(move |c| {
        for kept in [MINUTES, HOURS] {
            let sql = format!("DELETE FROM {} WHERE bucket < ?1", kept.table);
            c.execute(&sql, [now - kept.secs])?;
        }
        Ok(())
    })
    .await
}

/// A span of time in equal parts.
#[derive(Debug, Clone, Copy)]
pub struct Span {
    /// Unix seconds.
    pub from: i64,
    /// Seconds, a multiple of 60.
    pub step: u32,
    pub points: u32,
}

/// What a user moved through a listener in one part of a [`Span`].
#[derive(Debug)]
pub struct Moved {
    pub user: String,
    pub template: String,
    /// Which part, from 0.
    pub point: u32,
    pub bytes: Bytes,
}

/// What every user, or `user`, moved in `span`: from the hours when its parts
/// are made of them, and otherwise from the minutes.
pub async fn read(db: &Db, span: Span, user: Option<String>) -> anyhow::Result<Vec<Moved>> {
    let step = i64::from(span.step);
    let kept = if step % HOURS.width == 0 {
        HOURS
    } else {
        MINUTES
    };
    let end = span.from + step * i64::from(span.points);
    db.call(move |c| {
        c.prepare(&format!(
            "SELECT user_id, template, (bucket - ?1) / ?2, SUM(upload), SUM(download) FROM {} \
             WHERE user_id IN (SELECT id FROM users WHERE ?4 IS NULL OR id = ?4) \
             AND bucket >= ?1 AND bucket < ?3 GROUP BY 1, 2, 3",
            kept.table
        ))?
        .query_map(params![span.from, step, end, user], |r| {
            Ok(Moved {
                user: r.get(0)?,
                template: r.get(1)?,
                point: r.get(2)?,
                bytes: Bytes {
                    upload: r.get::<_, i64>(3)? as u64,
                    download: r.get::<_, i64>(4)? as u64,
                },
            })
        })?
        .collect()
    })
    .await
}

/// `GET /connections`, as far as it is about totals.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Totals {
    shoes_scope_totals: Option<Vec<ScopeTotal>>,
    shoes_peer_totals: Option<Vec<PeerTotal>>,
}

#[derive(Deserialize)]
struct ScopeTotal {
    inbound: String,
    scope: String,
    upload: u64,
    download: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PeerTotal {
    inbound: String,
    public_key: String,
    upload: u64,
    download: u64,
}

/// One of shoes' counts. A peer's bytes are in its listener's scope too, and
/// are counted as the peer's alone.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Count {
    Copy { inbound: String, scope: String },
    Peer { inbound: String, key: String },
}

type Counts = HashMap<Count, Bytes>;

fn counts(scopes: Vec<ScopeTotal>, peers: Vec<PeerTotal>) -> Counts {
    let copies = scopes.into_iter().filter_map(|t| {
        split_name(&t.inbound)?;
        let bytes = Bytes {
            upload: t.upload,
            download: t.download,
        };
        let count = Count::Copy {
            inbound: t.inbound,
            scope: t.scope,
        };
        Some((count, bytes))
    });
    let peers = peers.into_iter().map(|t| {
        let bytes = Bytes {
            upload: t.upload,
            download: t.download,
        };
        let count = Count::Peer {
            inbound: t.inbound,
            key: t.public_key,
        };
        (count, bytes)
    });
    copies.chain(peers).collect()
}

/// Who is behind each count. It forgets nothing: after a listener is renamed
/// or a user's keys change, shoes may still count under the old ones.
#[derive(Default)]
struct Owners {
    /// The mark of the shared listener of each name.
    listeners: HashMap<String, String>,
    /// The marks of shared listeners without one, which shoes calls `inbound-1`.
    unnamed: HashSet<String>,
    /// The user of each path, by the mark of the listener and its position.
    paths: HashMap<(String, u16), String>,
    /// The user of each WireGuard key, by the mark of the listener.
    keys: HashMap<String, HashMap<String, String>>,
}

impl Owners {
    fn learn(&mut self, rows: &[ManagedEntry], access: &Access) {
        for row in rows {
            let Some(mark) = &row.users else { continue };
            self.listeners.insert(base_name(row), mark.clone());
            if wireguard(&row.entry).is_some() && row.entry.get("name").is_none() {
                self.unnamed.insert(mark.clone());
            }
        }
        for g in &access.peers {
            let of = self.keys.entry(g.public_key.clone()).or_default();
            of.insert(g.template.clone(), g.user_id.clone());
        }
        for s in &access.seats {
            let path = (s.template.clone(), s.slot);
            self.paths.insert(path, s.user_id.clone());
        }
    }

    /// The user behind `count`, and the listener's mark.
    fn of(&self, count: &Count) -> Option<(String, String)> {
        match count {
            Count::Copy { inbound, scope } => {
                let (base, end) = split_name(inbound)?;
                // A user's id, or the mark of a listener with a path each.
                let (user, _) = end.split_once('.')?;
                let path = path_of(scope).map(|n| (user.to_owned(), n));
                if let Some(theirs) = path.and_then(|p| self.paths.get(&p)) {
                    return Some((theirs.clone(), user.to_owned()));
                }
                let mark = self.listeners.get(base).cloned();
                Some((user.to_owned(), mark.unwrap_or_default()))
            }
            Count::Peer { inbound, key } => {
                let of = self.keys.get(key)?;
                let mark = self.listeners.get(inbound);
                let (mark, user) = match mark.and_then(|m| of.get_key_value(m)) {
                    Some(found) => found,
                    None if inbound.starts_with("inbound-") => {
                        of.iter().find(|(m, _)| self.unnamed.contains(*m))?
                    }
                    None => return None,
                };
                Some((user.clone(), mark.clone()))
            }
        }
    }
}

/// The position of the WebSocket target that `scope` is in.
fn path_of(scope: &str) -> Option<u16> {
    let (_, rest) = scope.split_once("/websocket/")?;
    rest.split('/').next()?.parse().ok()
}

/// What `now` has that `before` hadn't, by whom it is of.
fn credits(now: &Counts, before: &Counts, owners: &Owners) -> Vec<Credit> {
    let mut sums: HashMap<(String, String), Bytes> = HashMap::new();
    for (count, total) in now {
        let grown = total.since(before.get(count).copied().unwrap_or_default());
        if grown != Bytes::default()
            && let Some(owner) = owners.of(count)
        {
            sums.entry(owner).or_default().add(grown);
        }
    }
    sums.into_iter()
        .map(|((user, template), bytes)| Credit {
            user,
            template,
            bytes,
        })
        .collect()
}

/// Reads shoes' totals and stores what users moved.
pub struct Meter {
    db: Db,
    supervisor: Supervisor,
    controller: Controller,
    uncounted: Uncounted,
    owners: Owners,
    /// The shoes that `last` is of.
    pid: Option<u32>,
    last: Counts,
    pruned: i64,
}

impl Meter {
    pub fn new(
        db: Db,
        supervisor: Supervisor,
        controller: Controller,
        uncounted: Uncounted,
    ) -> Meter {
        Meter {
            db,
            supervisor,
            controller,
            uncounted,
            owners: Owners::default(),
            pid: None,
            last: Counts::new(),
            pruned: 0,
        }
    }

    /// Reads every 10 s, and a last time once `stop` is dropped or sent.
    pub async fn run(mut self, mut stop: oneshot::Receiver<()>) {
        let mut failing = false;
        loop {
            let stopping = timeout(EVERY, &mut stop).await.is_ok();
            let read = self.read().await;
            if let Err(e) = &read
                && !failing
            {
                eprintln!("reading what users move: {e:#}");
            }
            failing = read.is_err();
            if stopping {
                return;
            }
        }
    }

    /// One reading. What it can't store stays for the next.
    pub async fn read(&mut self) -> anyhow::Result<()> {
        let pid = self.supervisor.status().pid;
        if pid.is_none() {
            return Ok(());
        }
        let totals: Totals = self
            .controller
            .get_json("/connections")
            .await
            .map_err(|e| anyhow::anyhow!("{e:?}"))?;
        if self.supervisor.status().pid != pid {
            // Which of the two answered?
            return Ok(());
        }
        // shoes counts from zero when it starts.
        if self.pid != pid {
            self.pid = pid;
            self.last.clear();
        }
        let (Some(scopes), Some(peers)) = (totals.shoes_scope_totals, totals.shoes_peer_totals)
        else {
            self.uncounted.store(true, Ordering::Relaxed);
            return Ok(());
        };
        self.uncounted.store(false, Ordering::Relaxed);

        let live = store::live_revision(&self.db).await?;
        let rows = live.map(|r| r.managed).unwrap_or_default();
        let access = users::access(&self.db).await?;
        self.owners.learn(&rows, &access);
        let counts = counts(scopes, peers);
        let credits = credits(&counts, &self.last, &self.owners);
        let now = now_secs();
        if !credits.is_empty() {
            record(&self.db, now, credits).await?;
        }
        self.last = counts;

        if now - self.pruned >= HOUR {
            prune(&self.db, now).await?;
            self.pruned = now;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn db() -> Db {
        let db = Db::open_in_memory().unwrap();
        let user = users::User {
            id: "u".into(),
            name: "Anna".into(),
            note: String::new(),
            disabled: None,
            expires_at: None,
            created_at: 0,
            access: None,
            quota: None,
        };
        assert!(users::add(&db, user).await.unwrap());
        db
    }

    fn credit(user: &str, upload: u64, download: u64) -> Vec<Credit> {
        vec![Credit {
            user: user.into(),
            template: "t".into(),
            bytes: Bytes { upload, download },
        }]
    }

    async fn downloads(db: &Db, from: i64, step: u32, points: u32) -> Vec<(u32, u64)> {
        let span = Span { from, step, points };
        let moved = read(db, span, None).await.unwrap();
        moved.iter().map(|m| (m.point, m.bytes.download)).collect()
    }

    #[tokio::test]
    async fn usage_is_kept_by_the_minute_and_the_hour() {
        let db = db().await;
        let t = 1_000_000 * HOUR;
        for (at, down) in [(t + 59, 1), (t + 60, 10), (t + 119, 100), (t + HOUR, 1000)] {
            record(&db, at, credit("u", 5, down)).await.unwrap();
        }
        // Someone who is gone.
        record(&db, t, credit("x", 5, 5)).await.unwrap();
        assert_eq!(downloads(&db, t, 60, 3).await, [(0, 1), (1, 110)]);
        assert_eq!(downloads(&db, t, 3600, 2).await, [(0, 111), (1, 1000)]);
        assert_eq!(downloads(&db, t, 7200, 1).await, [(0, 1111)]);
        assert_eq!(downloads(&db, t + HOUR, 3600, 2).await, [(0, 1000)]);

        prune(&db, t + 7 * DAY + 60).await.unwrap();
        assert_eq!(downloads(&db, t, 60, 400).await, [(1, 110), (60, 1000)]);
        prune(&db, t + 366 * DAY + HOUR).await.unwrap();
        assert_eq!(downloads(&db, t, 60, 400).await, []);
        assert_eq!(downloads(&db, t, 3600, 2).await, [(1, 1000)]);
        users::delete(&db, "u").await.unwrap();
        assert_eq!(downloads(&db, t, 3600, 2).await, []);
    }

    #[test]
    fn a_peer_of_a_listener_without_a_name_is_known_by_its_key() {
        let mut owners = Owners::default();
        owners.listeners.insert("named".into(), "m1".into());
        owners.unnamed.insert("m2".into());
        let of = [("m1", "anna"), ("m2", "boris")].map(|(m, u)| (m.to_owned(), u.to_owned()));
        owners.keys.insert("k".into(), HashMap::from(of));
        let user = |inbound: &str, key: &str| {
            let (inbound, key) = (inbound.into(), key.into());
            owners.of(&Count::Peer { inbound, key }).map(|(u, _)| u)
        };
        assert_eq!(user("named", "k").as_deref(), Some("anna"));
        assert_eq!(user("inbound-3", "k").as_deref(), Some("boris"));
        assert_eq!(user("else", "k"), None);
        assert_eq!(user("named", "k2"), None);
    }

    #[test]
    fn a_count_that_shrank_counts_for_nothing() {
        let copy = |down| {
            let inbound = "l.0123456789abcdef.89abcdef".into();
            let scope = "root".into();
            let bytes = Bytes {
                upload: 0,
                download: down,
            };
            Counts::from([(Count::Copy { inbound, scope }, bytes)])
        };
        let owners = Owners::default();
        assert_eq!(credits(&copy(5), &copy(9), &owners), []);
        let grown = credits(&copy(9), &copy(5), &owners);
        assert_eq!(grown.len(), 1);
        assert_eq!(grown[0].user, "0123456789abcdef");
        assert_eq!(grown[0].bytes.download, 4);
    }

    #[test]
    fn a_path_is_known_by_its_position() {
        let (mark, id) = ("0123456789abcdef", "fedcba9876543210");
        let mut owners = Owners::default();
        owners.listeners.insert("l".into(), mark.into());
        owners.paths.insert((mark.into(), 7), id.into());
        let of = |end: &str, scope: &str| {
            let (inbound, scope) = (format!("l.{end}.89abcdef"), scope.into());
            owners.of(&Count::Copy { inbound, scope }).unwrap()
        };
        let theirs = (id.to_owned(), mark.to_owned());
        assert_eq!(of(mark, "root/websocket/7"), theirs);
        assert_eq!(of(mark, "root/tls/a/b/websocket/7/tls/default"), theirs);
        // Nobody's: no user has the mark for an id.
        assert_eq!(of(mark, "root/websocket/8").0, mark);
        // A copy with a WebSocket in it.
        assert_eq!(of(id, "root/websocket/7"), theirs);
    }
}
