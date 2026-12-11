//! SQLite storage: one connection behind a mutex, numbered migrations.

use std::path::Path;
use std::sync::{Arc, Mutex};

use std::io::Write;

use anyhow::Context;
use rusqlite::Connection;

/// Ordered migrations; the version is the `PRAGMA user_version` after applying.
const MIGRATIONS: &[(i64, &str)] = &[
    (1, include_str!("../migrations/0001_init.sql")),
    (2, include_str!("../migrations/0002_config.sql")),
    (3, include_str!("../migrations/0003_managed.sql")),
    (4, include_str!("../migrations/0004_api_tokens.sql")),
    (5, include_str!("../migrations/0005_hub_settings.sql")),
    (6, include_str!("../migrations/0006_wireguard_clients.sql")),
    (7, include_str!("../migrations/0007_users.sql")),
    (8, include_str!("../migrations/0008_user_listeners.sql")),
    (9, include_str!("../migrations/0009_usage.sql")),
    (10, include_str!("../migrations/0010_quotas.sql")),
    (11, include_str!("../migrations/0011_retired_slots.sql")),
];

/// The highest schema version this binary knows.
pub const LATEST_VERSION: i64 = MIGRATIONS[MIGRATIONS.len() - 1].0;

/// How many `<db>.pre-v<N>` snapshots to keep; older ones are deleted.
const SNAPSHOTS_KEPT: usize = 3;

#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
}

impl Db {
    /// Open (creating with mode 0600 if needed) in WAL mode and migrate.
    ///
    /// Refuses, without writing, a database newer than this binary knows.
    /// Before migrating an existing database it writes a snapshot,
    /// `<path>.pre-v<current>`, and keeps the newest three.
    pub fn open(path: &Path) -> anyhow::Result<Db> {
        // Create the file 0600 before SQLite does; SQLite gives the -wal and
        // -shm files the same mode as the main database file.
        create_private(path, false).with_context(|| format!("creating {}", path.display()))?;
        // `mode` applies only on creation: tighten a database (and the -wal
        // and -shm a crash left) that an older release or an operator made
        // readable to others.
        tighten(path)?;
        let conn = Connection::open(path).with_context(|| format!("opening {}", path.display()))?;
        // Checked before anything writes to the file (WAL mode included).
        check_not_newer(&conn, path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Self::init(conn, Some(path))
    }

    pub fn open_in_memory() -> anyhow::Result<Db> {
        Self::init(Connection::open_in_memory()?, None)
    }

    fn init(mut conn: Connection, path: Option<&Path>) -> anyhow::Result<Db> {
        conn.pragma_update(None, "foreign_keys", "ON")?;
        migrate(&mut conn, path)?;
        Ok(Db {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    /// Run `f` on the blocking pool with exclusive access to the connection.
    ///
    /// A closure that panicked poisons the mutex. The connection is still
    /// sound (an open `Transaction` rolls back as the panic unwinds), so the
    /// next call takes it back, clears the poison and logs a warning, rather
    /// than failing every call until a restart.
    pub async fn call<F, T>(&self, f: F) -> anyhow::Result<T>
    where
        F: FnOnce(&mut Connection) -> rusqlite::Result<T> + Send + 'static,
        T: Send + 'static,
    {
        let conn = Arc::clone(&self.conn);
        tokio::task::spawn_blocking(move || {
            let mut guard = conn.lock().unwrap_or_else(|poisoned| {
                let _ = writeln!(
                    std::io::stderr(),
                    "shoes-admin: warn: a database call panicked earlier; reusing the connection"
                );
                conn.clear_poison();
                poisoned.into_inner()
            });
            f(&mut guard).map_err(anyhow::Error::from)
        })
        .await
        .context("database task failed")?
    }
}

pub fn schema_version(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row("PRAGMA user_version", [], |r| r.get(0))
}

/// Open `path` for writing with mode 0600, creating it if needed.
fn create_private(path: &Path, truncate: bool) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).mode(0o600);
    if truncate {
        opts.write(true).truncate(true);
    } else {
        opts.append(true);
    }
    opts.open(path)
}

/// Sets the database file, and its -wal and -shm when present, to 0600.
fn tighten(path: &Path) -> anyhow::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    for suffix in ["", "-wal", "-shm"] {
        let mut p = path.as_os_str().to_owned();
        p.push(suffix);
        let p = std::path::PathBuf::from(p);
        match std::fs::metadata(&p) {
            Ok(m) if m.permissions().mode() & 0o777 != 0o600 => {
                std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600))
                    .with_context(|| format!("setting {} to mode 0600", p.display()))?;
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e).with_context(|| format!("reading {}", p.display())),
        }
    }
    Ok(())
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "admin.db".into())
}

/// A database newer than this binary may hold rows an older binary would
/// misread (a downgrade can silently widen a stored permission), so refuse it.
fn check_not_newer(conn: &Connection, path: &Path) -> anyhow::Result<()> {
    let current = schema_version(conn)?;
    anyhow::ensure!(
        current <= LATEST_VERSION,
        "{name} is at schema version {current}, but this shoes-admin knows up to {LATEST_VERSION}. \
         Run a newer shoes-admin, or restore a snapshot made before the upgrade \
         ({name}.pre-v{LATEST_VERSION} or older, next to {name})",
        name = file_name(path),
    );
    Ok(())
}

/// The path of the snapshot taken before migrating from `version`.
pub fn snapshot_path(path: &Path, version: i64) -> std::path::PathBuf {
    let mut p = path.as_os_str().to_owned();
    p.push(format!(".pre-v{version}"));
    p.into()
}

/// Copy the database to `<path>.pre-v<version>` with SQLite's online backup
/// API, through a 0600 temporary file renamed into place.
fn write_snapshot(conn: &Connection, path: &Path, version: i64) -> anyhow::Result<()> {
    use rusqlite::backup::{Backup, StepResult};
    let dest = snapshot_path(path, version);
    let mut tmp = dest.clone().into_os_string();
    tmp.push(".tmp");
    let tmp = std::path::PathBuf::from(tmp);
    let result = (|| -> anyhow::Result<()> {
        create_private(&tmp, true).with_context(|| format!("creating {}", tmp.display()))?;
        let mut to =
            Connection::open(&tmp).with_context(|| format!("opening {}", tmp.display()))?;
        {
            let backup = Backup::new(conn, &mut to)?;
            let mut waits = 0;
            loop {
                match backup.step(-1)? {
                    StepResult::Done => break,
                    StepResult::More => {}
                    StepResult::Busy | StepResult::Locked => {
                        waits += 1;
                        anyhow::ensure!(waits < 500, "the database stayed locked");
                        std::thread::sleep(std::time::Duration::from_millis(10));
                    }
                    _ => anyhow::bail!("unexpected backup step result"),
                }
            }
        }
        to.close().map_err(|(_, e)| e)?;
        std::fs::rename(&tmp, &dest)
            .with_context(|| format!("renaming {} to {}", tmp.display(), dest.display()))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.with_context(|| format!("writing the snapshot {}", dest.display()))
}

/// Delete all but the newest `SNAPSHOTS_KEPT` snapshots: by modification
/// time, then by version. Best effort: a snapshot left behind is harmless.
fn prune_snapshots(path: &Path) {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return;
    };
    let dir = if dir.as_os_str().is_empty() {
        Path::new(".")
    } else {
        dir
    };
    let prefix = format!("{}.pre-v", name.to_string_lossy());
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut snapshots: Vec<(std::time::SystemTime, i64, std::path::PathBuf)> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let n = e.file_name().into_string().ok()?;
            let v = n.strip_prefix(&prefix)?.parse::<i64>().ok()?;
            let modified = e.metadata().ok()?.modified().ok()?;
            Some((modified, v, e.path()))
        })
        .collect();
    snapshots.sort_by_key(|a| std::cmp::Reverse((a.0, a.1)));
    for (_, _, p) in snapshots.into_iter().skip(SNAPSHOTS_KEPT) {
        let _ = std::fs::remove_file(p);
    }
}

/// Apply the migrations newer than the database. `path` is the file of an
/// on-disk database, snapshotted before an existing one (version 1 or more)
/// is migrated; a fresh one (version 0) needs no snapshot.
fn migrate(conn: &mut Connection, path: Option<&Path>) -> anyhow::Result<()> {
    migrate_with(conn, path, MIGRATIONS)
}

/// `migrate` over a given list, so tests can feed it one that fails. Each
/// migration and its `user_version` commit together, or neither does.
fn migrate_with(
    conn: &mut Connection,
    path: Option<&Path>,
    migrations: &[(i64, &str)],
) -> anyhow::Result<()> {
    let latest = migrations.last().map_or(0, |m| m.0);
    let current = schema_version(conn)?;
    anyhow::ensure!(
        current <= latest,
        "the database is at schema version {current}, but this shoes-admin knows up to {latest}"
    );
    if let Some(path) = path
        && (1..latest).contains(&current)
    {
        write_snapshot(conn, path, current)
            .with_context(|| format!("not migrating {}", path.display()))?;
        prune_snapshots(path);
    }
    for (version, sql) in migrations.iter().filter(|(v, _)| *v > current) {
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
        assert_eq!(
            db.call(|c| schema_version(c)).await.unwrap(),
            LATEST_VERSION
        );
    }

    #[tokio::test]
    async fn reopening_does_not_reapply() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("admin.db");
        drop(Db::open(&path).unwrap());
        let db = Db::open(&path).unwrap();
        assert_eq!(
            db.call(|c| schema_version(c)).await.unwrap(),
            LATEST_VERSION
        );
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
        // The connection is open and has written, so in WAL mode all three
        // files exist until it closes.
        for suffix in ["", "-wal", "-shm"] {
            let p = dir.path().join(format!("admin.db{suffix}"));
            assert!(p.exists(), "{} missing", p.display());
            let mode = std::fs::metadata(&p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "{}", p.display());
        }
    }

    /// Files an older release or an operator left readable are tightened on
    /// open, the -wal and -shm included.
    #[tokio::test]
    async fn open_tightens_loose_files() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("admin.db");
        // Kept open, so the -wal and -shm stay.
        let first = Db::open(&path).unwrap();
        first
            .call(|c| {
                c.execute(
                    "INSERT INTO audit_log(at, actor, action) VALUES (1,'a','b')",
                    [],
                )
            })
            .await
            .unwrap();
        let files: Vec<_> = ["", "-wal", "-shm"]
            .iter()
            .map(|s| dir.path().join(format!("admin.db{s}")))
            .collect();
        for p in &files {
            std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o644)).unwrap();
        }
        let _second = Db::open(&path).unwrap();
        for p in &files {
            let mode = std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "{}", p.display());
        }
    }

    #[tokio::test]
    async fn on_disk_database_uses_wal() {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::open(&dir.path().join("admin.db")).unwrap();
        let mode: String = db
            .call(|c| c.query_row("PRAGMA journal_mode", [], |r| r.get(0)))
            .await
            .unwrap();
        assert_eq!(mode, "wal");
    }

    #[tokio::test]
    async fn foreign_keys_are_enforced() {
        let dir = tempfile::tempdir().unwrap();
        for db in [
            Db::open_in_memory().unwrap(),
            Db::open(&dir.path().join("admin.db")).unwrap(),
        ] {
            let on: i64 = db
                .call(|c| c.query_row("PRAGMA foreign_keys", [], |r| r.get(0)))
                .await
                .unwrap();
            assert_eq!(on, 1);
            // A session for an account that doesn't exist.
            let err = db
                .call(|c| {
                    c.execute(
                        "INSERT INTO sessions (token_hash, account_id, created_at, expires_at) \
                         VALUES (x'00', 999, 1, 2)",
                        [],
                    )
                })
                .await
                .unwrap_err();
            assert!(format!("{err:#}").contains("FOREIGN KEY"), "{err:#}");
        }
    }

    /// A migration whose SQL fails leaves the database at the version it
    /// was, with nothing of the failed migration applied.
    #[test]
    fn failed_migration_keeps_the_version() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate_with(&mut conn, None, &MIGRATIONS[..1]).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), 1);
        let broken: &[(i64, &str)] = &[
            MIGRATIONS[0],
            (
                2,
                "CREATE TABLE half_done (a); INSERT INTO no_such_table VALUES (1);",
            ),
        ];
        let err = format!("{:#}", migrate_with(&mut conn, None, broken).unwrap_err());
        assert!(err.contains("migration 2"), "{err}");
        assert_eq!(schema_version(&conn).unwrap(), 1);
        let half: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE name = 'half_done'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(half, 0, "the failed migration rolled back");
    }

    /// A closure that panicked doesn't break every later call.
    #[tokio::test]
    async fn a_panicking_call_does_not_poison_the_database() {
        let db = Db::open_in_memory().unwrap();
        let failed = db
            .call(|c| -> rusqlite::Result<()> {
                c.execute(
                    "INSERT INTO audit_log(at, actor, action) VALUES (1,'a','b')",
                    [],
                )?;
                panic!("boom");
            })
            .await;
        assert!(failed.is_err());
        let n: i64 = db
            .call(|c| c.query_row("SELECT count(*) FROM audit_log", [], |r| r.get(0)))
            .await
            .unwrap();
        assert_eq!(n, 1);
    }

    /// A database file at `version`, with one audit row, closed.
    fn db_at_version(path: &Path, version: i64) {
        let conn = Connection::open(path).unwrap();
        for (v, sql) in MIGRATIONS.iter().filter(|(v, _)| *v <= version) {
            conn.execute_batch(sql).unwrap();
            conn.pragma_update(None, "user_version", v).unwrap();
        }
        conn.execute(
            "INSERT INTO audit_log(at, actor, action) VALUES (1,'old','data')",
            [],
        )
        .unwrap();
        conn.pragma_update(None, "user_version", version).unwrap();
    }

    #[test]
    fn newer_database_is_refused_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("admin.db");
        db_at_version(&path, LATEST_VERSION + 1);
        let before = std::fs::read(&path).unwrap();
        let err = format!("{:#}", Db::open(&path).err().expect("refused"));
        let newer = (LATEST_VERSION + 1).to_string();
        let latest = LATEST_VERSION.to_string();
        assert!(err.contains(&format!("schema version {newer}")), "{err}");
        assert!(err.contains(&format!("knows up to {latest}")), "{err}");
        assert!(err.contains(&format!("admin.db.pre-v{latest}")), "{err}");
        assert_eq!(std::fs::read(&path).unwrap(), before);
        for suffix in ["-wal", "-shm", &format!(".pre-v{newer}")] {
            assert!(!dir.path().join(format!("admin.db{suffix}")).exists());
        }
    }

    #[tokio::test]
    async fn snapshot_is_written_before_migrating() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("admin.db");
        db_at_version(&path, 1);
        let db = Db::open(&path).unwrap();
        assert_eq!(
            db.call(|c| schema_version(c)).await.unwrap(),
            LATEST_VERSION
        );
        let snap = snapshot_path(&path, 1);
        assert_eq!(snap, dir.path().join("admin.db.pre-v1"));
        let mode = std::fs::metadata(&snap).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        assert!(!dir.path().join("admin.db.pre-v1.tmp").exists());
        let conn = Connection::open(&snap).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), 1);
        let actor: String = conn
            .query_row("SELECT actor FROM audit_log", [], |r| r.get(0))
            .unwrap();
        assert_eq!(actor, "old");
        // Migration 2's table is not in the snapshot.
        let tables: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE name = 'config_revisions'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tables, 0);
    }

    #[test]
    fn only_the_newest_three_snapshots_are_kept() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("admin.db");
        // Older snapshots, oldest first; higher versions too, as after
        // restoring an old snapshot and upgrading again.
        let hour = std::time::Duration::from_secs(3600);
        let now = std::time::SystemTime::now();
        for (i, v) in [5, 4, 3, 2].into_iter().enumerate() {
            let p = snapshot_path(&path, v);
            std::fs::write(&p, b"old").unwrap();
            let f = std::fs::File::options().write(true).open(&p).unwrap();
            f.set_modified(now - hour * (10 - i as u32)).unwrap();
        }
        std::fs::write(dir.path().join("admin.db.pre-vx"), b"other").unwrap();
        db_at_version(&path, 1);
        drop(Db::open(&path).unwrap());
        let mut names: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .filter(|n| n.starts_with("admin.db.pre-v"))
            .collect();
        names.sort();
        assert_eq!(
            names,
            [
                "admin.db.pre-v1",
                "admin.db.pre-v2",
                "admin.db.pre-v3",
                "admin.db.pre-vx"
            ]
        );
    }

    #[test]
    fn fresh_and_current_databases_write_no_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("admin.db");
        drop(Db::open(&path).unwrap());
        drop(Db::open(&path).unwrap());
        let snapshots = std::fs::read_dir(dir.path())
            .unwrap()
            .filter(|e| {
                let n = e.as_ref().unwrap().file_name();
                n.to_string_lossy().contains(".pre-v")
            })
            .count();
        assert_eq!(snapshots, 0);
    }

    #[test]
    fn failed_snapshot_stops_the_migration() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("admin.db");
        db_at_version(&path, 1);
        // A directory where the temporary file would go makes the snapshot fail.
        std::fs::create_dir(dir.path().join("admin.db.pre-v1.tmp")).unwrap();
        let err = format!("{:#}", Db::open(&path).err().expect("refused"));
        assert!(err.contains("not migrating"), "{err}");
        assert!(err.contains("admin.db.pre-v1"), "{err}");
        let conn = Connection::open(&path).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), 1);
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
