//! What the hub knows about `panel.shoes.yaml` without reading it: the hash
//! it last wrote and the hash last seen on disk. `status()` compares the two,
//! so it never touches the file.

use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use super::render::rendered_hash;
use super::store;
use crate::db::Db;

#[derive(Default)]
struct Hashes {
    /// The hash of the file as the hub last wrote it (or took it as the
    /// baseline). Kept here first, then in the database; when a database
    /// write fails this copy is the true one, and `unpersisted` is set.
    expected: Option<String>,
    unpersisted: bool,
    /// The hash of the file as last read or written, `None` when it couldn't
    /// be read.
    seen: Option<String>,
    /// Bumped on every update of `seen` by the worker, so a read from
    /// outside it that raced the update is dropped.
    generation: u64,
}

pub(super) struct DiskState {
    path: PathBuf,
    hashes: Mutex<Hashes>,
    /// Set while the worker runs a job: it then owns `seen`, and reads from
    /// outside it are dropped (the file is briefly gone mid-swap).
    in_run: AtomicBool,
}

impl DiskState {
    pub(super) fn new(path: PathBuf) -> Self {
        Self {
            path,
            hashes: Mutex::new(Hashes::default()),
            in_run: AtomicBool::new(false),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Hashes> {
        self.hashes.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Whether the file seen differs from the one the hub wrote.
    pub(super) fn drift(&self) -> bool {
        let h = self.lock();
        h.expected
            .as_ref()
            .is_some_and(|e| h.seen.as_ref() != Some(e))
    }

    pub(super) fn expected(&self) -> Option<String> {
        self.lock().expected.clone()
    }

    /// At startup: the hash stored in the database.
    pub(super) fn load_expected(&self, hash: Option<String>) {
        let mut h = self.lock();
        h.expected = hash;
        h.unpersisted = false;
    }

    pub(super) fn set_in_run(&self, on: bool) {
        self.in_run.store(on, Ordering::SeqCst);
    }

    pub(super) fn generation(&self) -> u64 {
        self.lock().generation
    }

    /// The worker read or wrote the file: `hash` is what's on disk.
    pub(super) fn saw(&self, hash: &str) {
        let mut h = self.lock();
        h.seen = Some(hash.to_owned());
        h.generation += 1;
    }

    /// A read made outside the worker. Dropped when a run is in progress or
    /// the worker updated `seen` since `generation`, as the read may be stale.
    pub(super) fn offer(&self, generation: u64, hash: Option<String>) {
        let mut h = self.lock();
        if !self.in_run.load(Ordering::SeqCst) && h.generation == generation {
            h.seen = hash;
        }
    }

    /// Reads the file's hash off the async threads and offers it.
    pub(super) async fn poll(&self) {
        if self.in_run.load(Ordering::SeqCst) {
            return;
        }
        let generation = self.generation();
        let path = self.path.clone();
        let read = tokio::task::spawn_blocking(move || match std::fs::read_to_string(&path) {
            Ok(t) => Some(rendered_hash(&t)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(rendered_hash("")),
            Err(_) => None,
        })
        .await;
        if let Ok(hash) = read {
            self.offer(generation, hash);
        }
    }

    /// Records `hash` as the file the hub wrote: in memory at once, then in
    /// the database, retried once. Should that fail, memory keeps the true
    /// hash (so the hub's own file isn't drift) and `persist` retries later.
    pub(super) async fn record_expected(&self, db: &Db, hash: &str) -> anyhow::Result<()> {
        {
            let mut h = self.lock();
            h.expected = Some(hash.to_owned());
            h.unpersisted = true;
        }
        let written = match store::set_disk_hash(db, hash).await {
            Ok(()) => Ok(()),
            Err(_) => store::set_disk_hash(db, hash).await,
        };
        match written {
            Ok(()) => {
                let mut h = self.lock();
                if h.expected.as_deref() == Some(hash) {
                    h.unpersisted = false;
                }
                Ok(())
            }
            Err(e) => {
                eprintln!("recording the panel.shoes.yaml hash failed: {e:#}");
                Err(e)
            }
        }
    }

    /// Best effort: writes a hash a failed database write left in memory only.
    pub(super) async fn persist(&self, db: &Db) {
        let pending = {
            let h = self.lock();
            h.unpersisted.then(|| h.expected.clone()).flatten()
        };
        if let Some(hash) = pending {
            let _ = self.record_expected(db, &hash).await;
        }
    }
}
