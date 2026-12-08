//! Storage for config revisions and the last-written disk hash (migrations
//! 0002 and 0003, which added the managed rows).

use rusqlite::{OptionalExtension, Row, params};

use super::managed::ManagedEntry;
use super::{Outcome, Revision, RevisionSummary};
use crate::db::Db;

const MAX_LIST: u32 = 100;
/// How many revisions `prune` keeps by default.
pub const KEEP_REVISIONS: u32 = 200;

pub struct NewRevision {
    pub actor: String,
    pub message: String,
    pub custom_yaml: String,
    pub rendered_yaml: String,
    pub rendered_hash: String,
    pub outcome: Outcome,
    pub shoes_message: Option<String>,
    pub restored_from: Option<i64>,
    pub managed: Vec<ManagedEntry>,
}

const SUMMARY_COLS: &str = "id, created_at, actor, message, outcome, shoes_message, restored_from";
const FULL_COLS: &str = "id, created_at, actor, message, outcome, shoes_message, restored_from, custom_yaml, rendered_yaml, managed_json";

fn summary_from_row(r: &Row<'_>) -> rusqlite::Result<RevisionSummary> {
    let outcome: String = r.get(4)?;
    let outcome = Outcome::parse(&outcome).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            4,
            rusqlite::types::Type::Text,
            format!("unknown outcome {outcome:?}").into(),
        )
    })?;
    Ok(RevisionSummary {
        id: r.get(0)?,
        created_at: r.get(1)?,
        actor: r.get(2)?,
        message: r.get(3)?,
        outcome,
        shoes_message: r.get(5)?,
        restored_from: r.get(6)?,
    })
}

fn full_from_row(r: &Row<'_>) -> rusqlite::Result<Revision> {
    Ok(Revision {
        summary: summary_from_row(r)?,
        custom_yaml: r.get(7)?,
        rendered_yaml: r.get(8)?,
        managed: serde_json::from_str(&r.get::<_, String>(9)?).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(9, rusqlite::types::Type::Text, e.into())
        })?,
    })
}

pub async fn insert_revision(db: &Db, new: NewRevision) -> anyhow::Result<i64> {
    let now = crate::accounts::now_secs();
    let managed = serde_json::to_string(&new.managed)?;
    db.call(move |c| {
        c.execute(
            "INSERT INTO config_revisions (created_at, actor, message, custom_yaml, rendered_yaml, \
             rendered_hash, outcome, shoes_message, restored_from, managed_json) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                now,
                new.actor,
                new.message,
                new.custom_yaml,
                new.rendered_yaml,
                new.rendered_hash,
                new.outcome.as_str(),
                new.shoes_message,
                new.restored_from,
                managed
            ],
        )?;
        Ok(c.last_insert_rowid())
    })
    .await
}

/// Records a revision's outcome. Errs when there is no revision `id`, so a
/// lost row never passes for a recorded outcome.
pub async fn set_outcome(
    db: &Db,
    id: i64,
    outcome: Outcome,
    shoes_message: Option<String>,
) -> anyhow::Result<()> {
    let changed = db
        .call(move |c| {
            c.execute(
                "UPDATE config_revisions SET outcome = ?1, shoes_message = ?2 WHERE id = ?3",
                params![outcome.as_str(), shoes_message, id],
            )
        })
        .await?;
    if changed == 0 {
        anyhow::bail!("no config revision {id} to record the outcome of");
    }
    Ok(())
}

/// Records the text revision `id` runs as now: a change of users rewrites
/// the live revision's file (spec 31).
pub async fn set_rendered(db: &Db, id: i64, text: &str, hash: &str) -> anyhow::Result<()> {
    let row = (id, text.to_owned(), hash.to_owned());
    db.call(move |c| {
        c.execute(
            "UPDATE config_revisions SET rendered_yaml = ?2, rendered_hash = ?3 WHERE id = ?1",
            row,
        )
    })
    .await?;
    Ok(())
}

/// The newest revision whose outcome is `applied` or `unconfirmed`.
pub async fn live_revision(db: &Db) -> anyhow::Result<Option<Revision>> {
    db.call(|c| {
        c.query_row(
            &format!(
                "SELECT {FULL_COLS} FROM config_revisions \
                 WHERE outcome IN ('applied', 'unconfirmed') ORDER BY id DESC LIMIT 1"
            ),
            [],
            full_from_row,
        )
        .optional()
    })
    .await
}

pub async fn get_revision(db: &Db, id: i64) -> anyhow::Result<Option<Revision>> {
    db.call(move |c| {
        c.query_row(
            &format!("SELECT {FULL_COLS} FROM config_revisions WHERE id = ?1"),
            [id],
            full_from_row,
        )
        .optional()
    })
    .await
}

/// Newest first; `before` is an exclusive id cursor. `limit` is capped at 100.
pub async fn list_revisions(
    db: &Db,
    before: Option<i64>,
    limit: u32,
) -> anyhow::Result<Vec<RevisionSummary>> {
    let limit = limit.min(MAX_LIST);
    db.call(move |c| {
        let mut st = c.prepare(&format!(
            "SELECT {SUMMARY_COLS} FROM config_revisions \
             WHERE (?1 IS NULL OR id < ?1) ORDER BY id DESC LIMIT ?2"
        ))?;
        st.query_map(params![before, limit], summary_from_row)?
            .collect()
    })
    .await
}

/// Revisions still marked `pending`, oldest first.
pub async fn pending_revisions(db: &Db) -> anyhow::Result<Vec<Revision>> {
    db.call(|c| {
        let mut st = c.prepare(&format!(
            "SELECT {FULL_COLS} FROM config_revisions WHERE outcome = 'pending' ORDER BY id"
        ))?;
        st.query_map([], full_from_row)?.collect()
    })
    .await
}

pub async fn disk_hash(db: &Db) -> anyhow::Result<Option<String>> {
    db.call(|c| {
        Ok(
            c.query_row("SELECT disk_hash FROM config_state WHERE id = 1", [], |r| {
                r.get::<_, Option<String>>(0)
            })
            .optional()?
            .flatten(),
        )
    })
    .await
}

pub async fn set_disk_hash(db: &Db, hash: &str) -> anyhow::Result<()> {
    let hash = hash.to_owned();
    db.call(move |c| {
        c.execute(
            "INSERT INTO config_state (id, disk_hash) VALUES (1, ?1) \
             ON CONFLICT(id) DO UPDATE SET disk_hash = excluded.disk_hash",
            [hash],
        )?;
        Ok(())
    })
    .await
}

/// Delete the oldest revisions so at most `keep` remain, never the live one.
/// The live row counts toward `keep`: the newest `keep - 1` others stay.
pub async fn prune(db: &Db, keep: u32) -> anyhow::Result<()> {
    let others = keep.saturating_sub(1);
    db.call(move |c| {
        c.execute(
            "WITH live(id) AS (SELECT id FROM config_revisions \
                 WHERE outcome IN ('applied', 'unconfirmed') ORDER BY id DESC LIMIT 1) \
             DELETE FROM config_revisions \
             WHERE id NOT IN (SELECT id FROM live) \
             AND id NOT IN (SELECT id FROM config_revisions \
                 WHERE id NOT IN (SELECT id FROM live) ORDER BY id DESC LIMIT ?1)",
            [others],
        )?;
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::schema_version;

    fn new(outcome: Outcome) -> NewRevision {
        NewRevision {
            actor: "admin".into(),
            message: "msg".into(),
            custom_yaml: "a: 1\n".into(),
            rendered_yaml: "b: 2\n".into(),
            rendered_hash: "h".into(),
            outcome,
            shoes_message: None,
            restored_from: None,
            managed: Vec::new(),
        }
    }

    #[tokio::test]
    async fn migration_creates_tables() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(
            db.call(|c| schema_version(c)).await.unwrap(),
            crate::db::LATEST_VERSION
        );
        let n: i64 = db
            .call(|c| {
                c.query_row(
                    "SELECT count(*) FROM sqlite_master WHERE name IN ('config_revisions', 'config_state')",
                    [],
                    |r| r.get(0),
                )
            })
            .await
            .unwrap();
        assert_eq!(n, 2);
    }

    #[tokio::test]
    async fn live_is_latest_applied_or_unconfirmed() {
        let db = Db::open_in_memory().unwrap();
        assert!(live_revision(&db).await.unwrap().is_none());
        for o in [
            Outcome::Applied,
            Outcome::Rejected,
            Outcome::Unconfirmed,
            Outcome::CheckFailed,
        ] {
            insert_revision(&db, new(o)).await.unwrap();
        }
        let live = live_revision(&db).await.unwrap().unwrap();
        assert_eq!(live.summary.id, 3);
        assert_eq!(live.summary.outcome, Outcome::Unconfirmed);

        set_outcome(&db, 3, Outcome::Interrupted, Some("boom".into()))
            .await
            .unwrap();
        assert_eq!(live_revision(&db).await.unwrap().unwrap().summary.id, 1);
        let r = get_revision(&db, 3).await.unwrap().unwrap();
        assert_eq!(r.summary.shoes_message.as_deref(), Some("boom"));
    }

    #[tokio::test]
    async fn list_newest_first_with_before_cursor() {
        let db = Db::open_in_memory().unwrap();
        for _ in 0..5 {
            insert_revision(&db, new(Outcome::Applied)).await.unwrap();
        }
        let ids = |v: Vec<RevisionSummary>| v.into_iter().map(|s| s.id).collect::<Vec<_>>();
        assert_eq!(ids(list_revisions(&db, None, 2).await.unwrap()), [5, 4]);
        assert_eq!(
            ids(list_revisions(&db, Some(4), 10).await.unwrap()),
            [3, 2, 1]
        );
        assert_eq!(list_revisions(&db, None, 1000).await.unwrap().len(), 5);
    }

    #[tokio::test]
    async fn pending_lists_only_pending() {
        let db = Db::open_in_memory().unwrap();
        insert_revision(&db, new(Outcome::Pending)).await.unwrap();
        insert_revision(&db, new(Outcome::Applied)).await.unwrap();
        let p = pending_revisions(&db).await.unwrap();
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].summary.id, 1);
    }

    #[tokio::test]
    async fn prune_keeps_200_and_live() {
        let db = Db::open_in_memory().unwrap();
        insert_revision(&db, new(Outcome::Applied)).await.unwrap();
        for _ in 0..204 {
            insert_revision(&db, new(Outcome::Rejected)).await.unwrap();
        }
        prune(&db, KEEP_REVISIONS).await.unwrap();
        let count: i64 = db
            .call(|c| c.query_row("SELECT count(*) FROM config_revisions", [], |r| r.get(0)))
            .await
            .unwrap();
        assert_eq!(count, 200);
        assert!(get_revision(&db, 1).await.unwrap().is_some());
        assert!(get_revision(&db, 205).await.unwrap().is_some());
    }

    #[tokio::test]
    async fn set_outcome_of_a_missing_row_errs() {
        let db = Db::open_in_memory().unwrap();
        let err = set_outcome(&db, 42, Outcome::Applied, None)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("no config revision 42"), "{err:#}");
        let id = insert_revision(&db, new(Outcome::Pending)).await.unwrap();
        set_outcome(&db, id, Outcome::Rejected, Some("no".into()))
            .await
            .unwrap();
        let rev = get_revision(&db, id).await.unwrap().unwrap();
        assert_eq!(rev.summary.outcome, Outcome::Rejected);
        assert_eq!(rev.summary.shoes_message.as_deref(), Some("no"));
    }

    #[tokio::test]
    async fn restored_from_and_shoes_message_roundtrip() {
        let db = Db::open_in_memory().unwrap();
        let first = insert_revision(&db, new(Outcome::Applied)).await.unwrap();
        let id = insert_revision(
            &db,
            NewRevision {
                shoes_message: Some("Servers ready, eventually".into()),
                restored_from: Some(first),
                ..new(Outcome::Unconfirmed)
            },
        )
        .await
        .unwrap();
        let rev = get_revision(&db, id).await.unwrap().unwrap();
        assert_eq!(rev.summary.restored_from, Some(first));
        assert_eq!(
            rev.summary.shoes_message.as_deref(),
            Some("Servers ready, eventually")
        );
        let listed = &list_revisions(&db, None, 10).await.unwrap()[0];
        assert_eq!(listed, &rev.summary);
        let first = get_revision(&db, first).await.unwrap().unwrap();
        assert_eq!(first.summary.restored_from, None);
        assert_eq!(first.summary.shoes_message, None);
    }

    #[tokio::test]
    async fn disk_hash_roundtrip() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(disk_hash(&db).await.unwrap(), None);
        set_disk_hash(&db, "abc").await.unwrap();
        assert_eq!(disk_hash(&db).await.unwrap().as_deref(), Some("abc"));
        set_disk_hash(&db, "def").await.unwrap();
        assert_eq!(disk_hash(&db).await.unwrap().as_deref(), Some("def"));
    }

    #[tokio::test]
    async fn custom_yaml_bytes_preserved() {
        let db = Db::open_in_memory().unwrap();
        let text = "\u{feff}# comment\r\nkey: value # trailing\r\n\r\n";
        let mut n = new(Outcome::Applied);
        n.custom_yaml = text.into();
        let id = insert_revision(&db, n).await.unwrap();
        let r = get_revision(&db, id).await.unwrap().unwrap();
        assert_eq!(r.custom_yaml, text);
    }

    #[tokio::test]
    async fn managed_rows_roundtrip_in_order() {
        let db = Db::open_in_memory().unwrap();
        let rows = vec![
            ManagedEntry {
                user_ports: None,
                users: None,
                id: 2,
                enabled: true,
                note: "edge".into(),
                entry: serde_json::json!({"name": "b", "address": "0.0.0.0:443"}),
            },
            ManagedEntry {
                user_ports: None,
                users: None,
                id: 1,
                enabled: false,
                note: String::new(),
                entry: serde_json::json!({"address": "0.0.0.0:444"}),
            },
        ];
        let mut n = new(Outcome::Applied);
        n.managed = rows.clone();
        let id = insert_revision(&db, n).await.unwrap();
        assert_eq!(get_revision(&db, id).await.unwrap().unwrap().managed, rows);
        assert_eq!(live_revision(&db).await.unwrap().unwrap().managed, rows);
        let mut n = new(Outcome::Pending);
        n.managed = rows.clone();
        insert_revision(&db, n).await.unwrap();
        assert_eq!(pending_revisions(&db).await.unwrap()[0].managed, rows);
    }

    /// A database made before 0003 upgrades with its revisions intact, and
    /// they read back with no managed rows.
    #[tokio::test]
    async fn upgrade_from_0002_reads_no_rows() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("admin.db");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch(include_str!("../../migrations/0001_init.sql"))
                .unwrap();
            c.execute_batch(include_str!("../../migrations/0002_config.sql"))
                .unwrap();
            c.pragma_update(None, "user_version", 2).unwrap();
            c.execute(
                "INSERT INTO config_revisions (created_at, actor, custom_yaml, rendered_yaml, \
                 rendered_hash, outcome) VALUES (1, 'a', 'x: 1\n', '', 'h', 'applied')",
                [],
            )
            .unwrap();
        }
        let db = Db::open(&path).unwrap();
        assert_eq!(
            db.call(|c| schema_version(c)).await.unwrap(),
            crate::db::LATEST_VERSION
        );
        let rev = get_revision(&db, 1).await.unwrap().unwrap();
        assert_eq!(rev.custom_yaml, "x: 1\n");
        assert!(rev.managed.is_empty());
    }
}
