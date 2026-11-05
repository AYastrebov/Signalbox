//! SQLite storage: one connection behind a mutex, numbered migrations.

use std::path::Path;
use std::sync::{Arc, Mutex};

use anyhow::{Context, anyhow};
use rusqlite::Connection;

/// Ordered migrations; the version is the `PRAGMA user_version` after applying.
const MIGRATIONS: &[(i64, &str)] = &[
    (1, include_str!("../migrations/0001_init.sql")),
    (2, include_str!("../migrations/0002_config.sql")),
    (3, include_str!("../migrations/0003_managed.sql")),
];

#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
}

impl Db {
    /// Open (creating with mode 0600 if needed) in WAL mode and migrate.
    pub fn open(path: &Path) -> anyhow::Result<Db> {
        use std::os::unix::fs::OpenOptionsExt;
        // Create the file 0600 before SQLite does; SQLite gives the -wal and
        // -shm files the same mode as the main database file.
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .open(path)
            .with_context(|| format!("creating {}", path.display()))?;
        let conn = Connection::open(path).with_context(|| format!("opening {}", path.display()))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> anyhow::Result<Db> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(mut conn: Connection) -> anyhow::Result<Db> {
        conn.pragma_update(None, "foreign_keys", "ON")?;
        migrate(&mut conn)?;
        Ok(Db {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    /// Run `f` on the blocking pool with exclusive access to the connection.
    pub async fn call<F, T>(&self, f: F) -> anyhow::Result<T>
    where
        F: FnOnce(&mut Connection) -> rusqlite::Result<T> + Send + 'static,
        T: Send + 'static,
    {
        let conn = Arc::clone(&self.conn);
        tokio::task::spawn_blocking(move || {
            let mut guard = conn.lock().map_err(|_| anyhow!("database lock poisoned"))?;
            f(&mut guard).map_err(anyhow::Error::from)
        })
        .await
        .context("database task failed")?
    }
}

pub fn schema_version(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row("PRAGMA user_version", [], |r| r.get(0))
}

fn migrate(conn: &mut Connection) -> anyhow::Result<()> {
    let current = schema_version(conn)?;
    for (version, sql) in MIGRATIONS.iter().filter(|(v, _)| *v > current) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)
            .with_context(|| format!("migration {version}"))?;
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn fresh_db_is_at_latest_version() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(db.call(|c| schema_version(c)).await.unwrap(), 3);
    }

    #[tokio::test]
    async fn reopening_does_not_reapply() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("admin.db");
        drop(Db::open(&path).unwrap());
        let db = Db::open(&path).unwrap();
        assert_eq!(db.call(|c| schema_version(c)).await.unwrap(), 3);
    }

    #[tokio::test]
    async fn db_file_is_0600() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("admin.db");
        let db = Db::open(&path).unwrap();
        db.call(|c| {
            c.execute(
                "INSERT INTO audit_log(at, actor, action) VALUES (1,'a','b')",
                [],
            )
        })
        .await
        .unwrap();
        for suffix in ["", "-wal", "-shm"] {
            let p = dir.path().join(format!("admin.db{suffix}"));
            if p.exists() {
                let mode = std::fs::metadata(&p).unwrap().permissions().mode() & 0o777;
                assert_eq!(mode, 0o600, "{}", p.display());
            }
        }
    }

    #[tokio::test]
    async fn migration_0001_creates_tables() {
        let db = Db::open_in_memory().unwrap();
        let names: Vec<String> = db
            .call(|c| {
                let mut st = c.prepare("SELECT name FROM sqlite_master WHERE type='table'")?;
                st.query_map([], |r| r.get(0))?.collect()
            })
            .await
            .unwrap();
        for t in ["accounts", "sessions", "audit_log"] {
            assert!(names.iter().any(|n| n == t), "missing {t}");
        }
    }
}
