//! The apply pipeline: one worker task that owns `panel.shoes.yaml`. Each run
//! checks the candidate with `shoes check`, swaps it in, reloads (or restarts)
//! shoes, confirms the result from shoes' own output and rolls back when shoes
//! refused it. It never reports success that shoes didn't confirm.

use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use anyhow::{Context, anyhow};
use tokio::io::AsyncWriteExt;
use tokio::sync::{Semaphore, broadcast, mpsc, oneshot};
use tokio::task::AbortHandle;
use tokio::time::Instant;

use super::check::{Candidate, Checker, human, remove_stale_candidates};
use super::confirm::{Confirm, await_reload, await_restart, exit_message, next_event};
use super::files::{private_file, read_or_empty};
use super::render::{
    CustomInfo, HEADER, MARKER, redact_main_yaml, render, rendered_hash, validate_custom,
};
use super::store::{self, NewRevision};
use super::{
    ApplyOutcome, ApplyResult, CheckResult, ConfigStatus, ConfigView, ImpactKind, Outcome, Problem,
    SCHEMA_VERSION,
};
use crate::db::Db;
use crate::supervisor::{OutputEvent, ShoesState, Supervisor, SupervisorEvent};

const PANEL_FILE: &str = "panel.shoes.yaml";
const PREV_FILE: &str = "panel.shoes.yaml.prev";
const MAIN_FILE: &str = "main.yaml";

pub struct PipelineDeps {
    pub db: Db,
    pub supervisor: Supervisor,
    pub shoes_bin: PathBuf,
    pub config_dir: PathBuf,
}

#[derive(Debug, Clone, Copy)]
pub struct PipelineTiming {
    pub check_timeout: Duration,
    pub confirm_timeout: Duration,
    pub batch_window: Duration,
    /// How often the file on disk is looked at for hand edits, so `status()`
    /// can answer from memory.
    pub disk_poll: Duration,
    /// After a run ended `unconfirmed`, how long the next reload first waits
    /// for that earlier reload's late answer before sending its own SIGHUP.
    pub late_confirm_grace: Duration,
}

impl PipelineTiming {
    pub fn production(batch_window: Duration) -> Self {
        Self {
            check_timeout: Duration::from_secs(15),
            confirm_timeout: Duration::from_secs(30),
            batch_window,
            disk_poll: Duration::from_secs(2),
            late_confirm_grace: Duration::from_secs(2),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Urgency {
    /// Runs at once, or right after the current run (the editor's Apply).
    Now,
    /// Waits for `batch_window` without new batched requests, then runs once
    /// with the latest one (automated changes, from M3).
    ///
    /// The window is a debounce: each new batched request restarts it, up
    /// to four windows from the batch's first request. Each request's
    /// `expected_live` is checked when the batch runs: a stale one gets
    /// `Stale`, the latest of the others runs, and the rest get its result.
    /// Batched callers apply a desired state rather than an edit of one
    /// revision: they pass the live revision as they read it (`None` while
    /// there is none), not a revision a user edited.
    Batched,
}

#[derive(Debug)]
pub struct ApplyRequest {
    pub custom_yaml: String,
    pub message: String,
    pub actor: String,
    /// The live revision the caller based its edit on; `None` means "no live
    /// revision yet".
    pub expected_live: Option<i64>,
    pub urgency: Urgency,
    pub restored_from: Option<i64>,
}

#[derive(Debug)]
pub enum ApplyError {
    /// `expected_live` no longer matches the live revision.
    Stale {
        live: Option<i64>,
    },
    /// The custom text breaks the panel's rules; nothing was recorded.
    Invalid(Vec<Problem>),
    /// The file on disk was changed by hand; resolve that first.
    Drift,
    /// There is no drift to resolve.
    NoDrift,
    Internal(anyhow::Error),
}

impl fmt::Display for ApplyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ApplyError::Stale { live } => write!(f, "stale edit; the live revision is {live:?}"),
            ApplyError::Invalid(p) => write!(f, "invalid custom text ({} problems)", p.len()),
            ApplyError::Drift => f.write_str("panel.shoes.yaml was changed on disk"),
            ApplyError::NoDrift => f.write_str("panel.shoes.yaml has not drifted"),
            ApplyError::Internal(e) => write!(f, "{e:#}"),
        }
    }
}

impl std::error::Error for ApplyError {}

impl From<anyhow::Error> for ApplyError {
    fn from(e: anyhow::Error) -> Self {
        ApplyError::Internal(e)
    }
}

type Reply = Result<ApplyResult, ApplyError>;

/// How many batch windows a batch may collect for, from its first request.
const BATCH_CAP_WINDOWS: u32 = 4;

/// A copy of a result for the other waiters of a batched run.
fn dup(r: &Reply) -> Reply {
    match r {
        Ok(v) => Ok(v.clone()),
        Err(ApplyError::Stale { live }) => Err(ApplyError::Stale { live: *live }),
        Err(ApplyError::Invalid(p)) => Err(ApplyError::Invalid(p.clone())),
        Err(ApplyError::Drift) => Err(ApplyError::Drift),
        Err(ApplyError::NoDrift) => Err(ApplyError::NoDrift),
        Err(ApplyError::Internal(e)) => Err(ApplyError::Internal(anyhow!("{e:#}"))),
    }
}

/// How to settle a hand-edited `panel.shoes.yaml`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DriftResolution {
    /// Keep the file: apply its entries (without the panel's header and
    /// marker) as a new revision, through `shoes check` and a reload.
    Import,
    /// Discard the edit: apply the live revision again.
    Overwrite,
}

enum Work {
    Apply(ApplyRequest),
    Resolve { how: DriftResolution, actor: String },
}

impl Work {
    fn urgency(&self) -> Urgency {
        match self {
            Work::Apply(req) => req.urgency,
            Work::Resolve { .. } => Urgency::Now,
        }
    }
}

struct Job {
    work: Work,
    reply: oneshot::Sender<Reply>,
}

/// What `status()` needs without touching the database or the disk.
#[derive(Default)]
struct Cached {
    /// The hash of the file as the hub last wrote it (or took it as the
    /// baseline). Kept here first, then in the database; when a database
    /// write fails this copy is the true one, and `unpersisted` is set.
    expected: Option<String>,
    unpersisted: bool,
    /// The hash of the file as last read or written, `None` when it couldn't
    /// be read.
    seen: Option<String>,
    /// Bumped on every update of `seen` by the worker, so a background read
    /// that raced it is dropped.
    seen_gen: u64,
    live: Option<(i64, Outcome)>,
}

/// The event stream of a run that ended silent, whose answer may still come.
struct Outstanding {
    /// The revision that answer would settle; `None` after a rollback
    /// restart, whose late answer only needs to be kept from the next run.
    revision: Option<i64>,
    rx: broadcast::Receiver<SupervisorEvent>,
}

struct Inner {
    deps: PipelineDeps,
    outstanding: Mutex<Option<Outstanding>>,
    timing: PipelineTiming,
    cached: Mutex<Cached>,
    /// Set while the worker runs a job: it then owns `seen`, and the
    /// background poll leaves it alone (the file is briefly gone mid-swap).
    in_run: AtomicBool,
    check_permit: Semaphore,
    check_current: Mutex<Option<AbortHandle>>,
}

#[derive(Clone)]
pub struct Pipeline {
    inner: Arc<Inner>,
    tx: mpsc::UnboundedSender<Job>,
}

impl Pipeline {
    /// Reconciles the stored state with the disk, then starts the worker.
    pub async fn start(deps: PipelineDeps, timing: PipelineTiming) -> anyhow::Result<Pipeline> {
        let inner = Arc::new(Inner {
            deps,
            timing,
            cached: Mutex::new(Cached::default()),
            outstanding: Mutex::new(None),
            in_run: AtomicBool::new(false),
            check_permit: Semaphore::new(1),
            check_current: Mutex::new(None),
        });
        inner.reconcile().await?;
        let (tx, rx) = mpsc::unbounded_channel();
        tokio::spawn(worker(inner.clone(), rx));
        tokio::spawn(poll_disk(Arc::downgrade(&inner)));
        Ok(Pipeline { inner, tx })
    }

    /// Validates and `shoes check`s a candidate without applying it. One check
    /// runs at a time: a newer call cancels the older, which then errs.
    pub async fn check(&self, custom_yaml: &str) -> anyhow::Result<CheckResult> {
        let inner = self.inner.clone();
        let custom = custom_yaml.to_owned();
        // Spawned and registered under one lock, so two calls can't both
        // register and leave the older of them running uncancelled.
        let task = {
            let mut current = lock(&self.inner.check_current);
            let task = tokio::spawn(async move {
                let _permit = inner.check_permit.acquire().await?;
                inner.check_only(&custom).await
            });
            if let Some(older) = current.replace(task.abort_handle()) {
                older.abort();
            }
            task
        };
        match task.await {
            Ok(res) => res,
            Err(e) if e.is_cancelled() => Err(anyhow!("cancelled by a newer check")),
            Err(e) => Err(anyhow!("check task failed: {e}")),
        }
    }

    /// Queues an apply and waits for the outcome of the run that included it.
    pub async fn apply(&self, req: ApplyRequest) -> Result<ApplyResult, ApplyError> {
        self.submit(Work::Apply(req)).await
    }

    /// Settles a hand edit of the file. Runs in the worker, so it is
    /// serialised with applies. Errs with `NoDrift` when nothing drifted.
    pub async fn resolve_drift(
        &self,
        how: DriftResolution,
        actor: &str,
    ) -> Result<ApplyResult, ApplyError> {
        self.submit(Work::Resolve {
            how,
            actor: actor.to_owned(),
        })
        .await
    }

    async fn submit(&self, work: Work) -> Reply {
        let (reply, rx) = oneshot::channel();
        self.tx
            .send(Job { work, reply })
            .map_err(|_| anyhow!("the apply worker stopped"))?;
        rx.await
            .map_err(|_| anyhow!("the apply worker stopped mid-run"))?
    }

    pub async fn view(&self) -> anyhow::Result<ConfigView> {
        let inner = &self.inner;
        let live = store::live_revision(&inner.deps.db).await?;
        let generation = inner.seen_generation();
        let disk = read_or_empty(&inner.path(PANEL_FILE)).await?;
        let disk_hash = rendered_hash(&disk);
        inner.offer_seen(generation, Some(disk_hash.clone()));
        let drift = lock(&inner.cached)
            .expected
            .as_ref()
            .is_some_and(|h| *h != disk_hash);
        let main_yaml = redact_main_yaml(&read_or_empty(&inner.path(MAIN_FILE)).await?);
        let (live, custom_yaml, rendered_yaml) = match live {
            Some(r) => (Some(r.summary), r.custom_yaml, r.rendered_yaml),
            None => (None, String::new(), disk),
        };
        Ok(ConfigView {
            live,
            custom_yaml,
            rendered_yaml,
            main_yaml,
            drift,
            schema_version: SCHEMA_VERSION.to_string(),
        })
    }

    /// The live revision and its outcome, and whether the disk drifted.
    /// Answers from memory: the disk is looked at every `disk_poll` (and by
    /// `view()` and every run), so a hand edit shows within a poll.
    pub fn status(&self) -> ConfigStatus {
        let c = lock(&self.inner.cached);
        let live = c.live;
        let drift = c
            .expected
            .as_ref()
            .is_some_and(|h| c.seen.as_ref() != Some(h));
        drop(c);
        ConfigStatus {
            live_revision: live.map(|(id, _)| id),
            outcome: live.map(|(_, o)| o),
            drift,
        }
    }
}

/// A revision that holds the disk text as it is.
fn imported(disk: &str, actor: &str, message: &str) -> NewRevision {
    NewRevision {
        actor: actor.to_owned(),
        message: message.to_owned(),
        custom_yaml: disk.to_owned(),
        rendered_yaml: disk.to_owned(),
        rendered_hash: rendered_hash(disk),
        outcome: Outcome::Applied,
        shoes_message: None,
        restored_from: None,
    }
}

/// The custom entries of a hand-edited file: the text without the panel's
/// header line, its marker line, and the `[]` body of an empty render.
fn strip_rendered(disk: &str) -> String {
    let mut rest = disk;
    for line in [HEADER, MARKER] {
        if let Some(after) = rest.strip_prefix(line) {
            match after.strip_prefix('\n') {
                Some(after) => rest = after,
                None if after.is_empty() => rest = after,
                None => {}
            }
        }
    }
    if rest.trim() == "[]" {
        String::new()
    } else {
        rest.to_owned()
    }
}

/// What shoes runs when a run starts, and how messages name it.
struct Running {
    text: String,
    name: &'static str,
}

/// How a run treats the file on disk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RunMode {
    /// A hand edit on disk refuses the run.
    Normal,
    /// Resolving drift: runs over the hand edit, and leaves the drift standing
    /// when the run doesn't replace the file.
    OverDrift,
    /// As `OverDrift`, and applies even when the text renders to what is on
    /// disk: shoes runs with `--no-reload`, so the file isn't what it runs.
    Import,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Looks at the file every `disk_poll` until the pipeline is dropped.
async fn poll_disk(inner: Weak<Inner>) {
    let Some(every) = inner.upgrade().map(|i| i.timing.disk_poll) else {
        return;
    };
    loop {
        tokio::time::sleep(every).await;
        let Some(inner) = inner.upgrade() else { return };
        inner.poll_once().await;
    }
}

async fn worker(inner: Arc<Inner>, mut rx: mpsc::UnboundedReceiver<Job>) {
    let mut carried: Option<Job> = None;
    loop {
        let job = match carried.take() {
            Some(job) => job,
            None => match rx.recv().await {
                Some(job) => job,
                None => return,
            },
        };
        if job.work.urgency() == Urgency::Now {
            let _ = job.reply.send(inner.handle(job.work).await);
            continue;
        }
        // Batched: collect until the window passes quietly, or until the
        // cap from the first request, so a steady stream still runs. A `Now`
        // request ends the window early and runs after the batch, in arrival
        // order.
        let window = inner.timing.batch_window;
        let cap = Instant::now() + window * BATCH_CAP_WINDOWS;
        let mut batch = vec![job];
        loop {
            let wait = window.min(cap.saturating_duration_since(Instant::now()));
            match tokio::time::timeout(wait, rx.recv()).await {
                Ok(Some(next)) if next.work.urgency() == Urgency::Batched => batch.push(next),
                Ok(Some(next)) => {
                    carried = Some(next);
                    break;
                }
                Ok(None) | Err(_) => break,
            }
        }
        inner.run_batch(batch).await;
    }
}

impl Inner {
    fn path(&self, name: &str) -> PathBuf {
        self.deps.config_dir.join(name)
    }

    /// Startup: brings the stored state in line with the disk before the
    /// worker takes requests.
    async fn reconcile(&self) -> anyhow::Result<()> {
        let db = &self.deps.db;
        remove_stale_candidates(&self.deps.config_dir).await?;
        let disk = read_or_empty(&self.path(PANEL_FILE)).await?;
        let disk_hash = rendered_hash(&disk);
        // A run cut short by a restart: the file it left decides what it was.
        let pending = store::pending_revisions(db).await?;
        for rev in &pending {
            let (outcome, note) = if rendered_hash(&rev.rendered_yaml) == disk_hash {
                (
                    Outcome::Unconfirmed,
                    "the hub restarted before shoes confirmed this change; it may be running the file",
                )
            } else {
                (
                    Outcome::Interrupted,
                    "the hub restarted during this apply; the file on disk is not this revision",
                )
            };
            store::set_outcome(db, rev.summary.id, outcome, Some(note.to_owned())).await?;
        }
        // Hand edits made before the first start are kept as revision 1,
        // whatever they contain.
        let none_yet = store::list_revisions(db, None, 1).await?.is_empty();
        let import = none_yet && !matches!(disk.trim(), "" | "[]");
        if import {
            store::insert_revision(db, imported(&disk, "system", "Imported from disk")).await?;
        }
        // After a cut-short run the stored hash may be the one it was about
        // to write, and an import makes the file the baseline; otherwise the
        // hash is kept, so edits made while the hub was down show as drift.
        if import || !pending.is_empty() || store::disk_hash(db).await?.is_none() {
            store::set_disk_hash(db, &disk_hash).await?;
        }
        lock(&self.cached).expected = store::disk_hash(db).await?;
        self.saw_disk(&disk_hash);
        self.refresh_live().await
    }

    async fn handle(&self, work: Work) -> Reply {
        self.in_run.store(true, Ordering::SeqCst);
        self.persist_expected().await;
        let reply = match work {
            Work::Apply(req) => self.run(req, RunMode::Normal).await,
            Work::Resolve { how, actor } => self.resolve(how, &actor).await,
        };
        self.in_run.store(false, Ordering::SeqCst);
        reply
    }

    /// Runs a batch once, with its latest request. Each request's own
    /// `expected_live` is checked first: a stale one gets `Stale`, and the
    /// rest get the run's result.
    async fn run_batch(&self, batch: Vec<Job>) {
        let live = match store::live_revision(&self.deps.db).await {
            Ok(live) => live.map(|r| r.summary.id),
            Err(e) => {
                let err: Reply = Err(ApplyError::Internal(e));
                for job in batch {
                    let _ = job.reply.send(dup(&err));
                }
                return;
            }
        };
        let mut current = Vec::new();
        for job in batch {
            let expected = match &job.work {
                Work::Apply(req) => req.expected_live,
                Work::Resolve { .. } => live,
            };
            if expected == live {
                current.push(job);
            } else {
                let _ = job.reply.send(Err(ApplyError::Stale { live }));
            }
        }
        let Some(last) = current.pop() else { return };
        let result = self.handle(last.work).await;
        for job in current {
            let _ = job.reply.send(dup(&result));
        }
        let _ = last.reply.send(result);
    }

    fn seen_generation(&self) -> u64 {
        lock(&self.cached).seen_gen
    }

    /// The worker read or wrote the file: `hash` is what's on disk.
    fn saw_disk(&self, hash: &str) {
        let mut c = lock(&self.cached);
        c.seen = Some(hash.to_owned());
        c.seen_gen += 1;
    }

    /// A read made outside the worker. Dropped when a run is in progress or
    /// the worker updated `seen` since `generation`, as the read may be stale.
    fn offer_seen(&self, generation: u64, hash: Option<String>) {
        let mut c = lock(&self.cached);
        if !self.in_run.load(Ordering::SeqCst) && c.seen_gen == generation {
            c.seen = hash;
        }
    }

    /// Reads the file's hash off the async threads and offers it.
    async fn poll_once(&self) {
        if self.in_run.load(Ordering::SeqCst) {
            return;
        }
        let generation = self.seen_generation();
        let path = self.path(PANEL_FILE);
        let read = tokio::task::spawn_blocking(move || match std::fs::read_to_string(&path) {
            Ok(t) => Some(rendered_hash(&t)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(rendered_hash("")),
            Err(_) => None,
        })
        .await;
        if let Ok(hash) = read {
            self.offer_seen(generation, hash);
        }
    }

    /// Records `hash` as the file the hub wrote: in memory at once, then in
    /// the database, retried once. Should that fail, memory keeps the true
    /// hash (so the hub's own file isn't drift) and the next run persists it.
    async fn record_expected(&self, hash: &str) -> anyhow::Result<()> {
        {
            let mut c = lock(&self.cached);
            c.expected = Some(hash.to_owned());
            c.unpersisted = true;
        }
        let db = &self.deps.db;
        let written = match store::set_disk_hash(db, hash).await {
            Ok(()) => Ok(()),
            Err(_) => store::set_disk_hash(db, hash).await,
        };
        match written {
            Ok(()) => {
                let mut c = lock(&self.cached);
                if c.expected.as_deref() == Some(hash) {
                    c.unpersisted = false;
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
    async fn persist_expected(&self) {
        let pending = {
            let c = lock(&self.cached);
            c.unpersisted.then(|| c.expected.clone()).flatten()
        };
        if let Some(hash) = pending {
            let _ = self.record_expected(&hash).await;
        }
    }

    /// The hash the hub last wrote, as `status()` compares against.
    fn expected_hash(&self) -> Option<String> {
        lock(&self.cached).expected.clone()
    }

    async fn resolve(&self, how: DriftResolution, actor: &str) -> Reply {
        let db = &self.deps.db;
        let disk = read_or_empty(&self.path(PANEL_FILE)).await?;
        self.saw_disk(&rendered_hash(&disk));
        if self.expected_hash() == Some(rendered_hash(&disk)) {
            return Err(ApplyError::NoDrift);
        }
        match how {
            DriftResolution::Import => {
                let live = store::live_revision(db).await?;
                let req = ApplyRequest {
                    custom_yaml: strip_rendered(&disk),
                    message: "Imported from disk after a hand edit".to_owned(),
                    actor: actor.to_owned(),
                    expected_live: live.map(|r| r.summary.id),
                    urgency: Urgency::Now,
                    restored_from: None,
                };
                self.run(req, RunMode::Import).await
            }
            DriftResolution::Overwrite => {
                let live = store::live_revision(db).await?;
                let req = ApplyRequest {
                    custom_yaml: live
                        .as_ref()
                        .map(|r| r.custom_yaml.clone())
                        .unwrap_or_default(),
                    message: "Overwrote a hand edit".to_owned(),
                    actor: actor.to_owned(),
                    expected_live: live.map(|r| r.summary.id),
                    urgency: Urgency::Now,
                    restored_from: None,
                };
                self.run(req, RunMode::OverDrift).await
            }
        }
    }

    async fn refresh_live(&self) -> anyhow::Result<()> {
        let live = store::live_revision(&self.deps.db)
            .await?
            .map(|r| (r.summary.id, r.summary.outcome));
        lock(&self.cached).live = live;
        Ok(())
    }

    async fn check_only(&self, custom: &str) -> anyhow::Result<CheckResult> {
        let info = match validate_custom(custom) {
            Ok(info) => info,
            Err(problems) => {
                return Ok(CheckResult {
                    ok: false,
                    problems,
                    impact: None,
                });
            }
        };
        let rendered = render("", custom);
        if let Err(problem) = self.shoes_check(&rendered, &info).await? {
            return Ok(CheckResult {
                ok: false,
                problems: vec![problem],
                impact: None,
            });
        }
        let old = match store::live_revision(&self.deps.db).await? {
            Some(r) => r.rendered_yaml,
            None => read_or_empty(&self.path(PANEL_FILE)).await?,
        };
        let main = read_or_empty(&self.path(MAIN_FILE)).await?;
        let mut impact = super::impact::impact(&old, &rendered, &main);
        // An apply restarts shoes that isn't running and ready.
        if impact.kind != ImpactKind::None
            && self.deps.supervisor.status().state != ShoesState::Ready
        {
            impact.kind = ImpactKind::Restart;
        }
        Ok(CheckResult {
            ok: true,
            problems: Vec::new(),
            impact: Some(impact),
        })
    }

    /// Writes `rendered` as a candidate and runs `shoes check` on it. On
    /// success the candidate is returned for the swap; otherwise it's removed
    /// and the problem returned.
    async fn shoes_check(
        &self,
        rendered: &str,
        info: &CustomInfo,
    ) -> anyhow::Result<Result<Candidate, Problem>> {
        Checker {
            shoes_bin: &self.deps.shoes_bin,
            config_dir: &self.deps.config_dir,
            main_file: &self.path(MAIN_FILE),
            timeout: self.timing.check_timeout,
        }
        .run(rendered, info)
        .await
    }

    /// One apply run. Every check that can refuse the request happens here,
    /// in the worker, so it sees the state left by the previous run.
    async fn run(&self, req: ApplyRequest, mode: RunMode) -> Reply {
        let db = &self.deps.db;
        let disk = read_or_empty(&self.path(PANEL_FILE)).await?;
        let disk_hash = rendered_hash(&disk);
        self.saw_disk(&disk_hash);
        let stored_hash = self.expected_hash();
        let drifted = stored_hash.as_ref().is_some_and(|h| *h != disk_hash);
        if mode == RunMode::Normal && drifted {
            return Err(ApplyError::Drift);
        }
        let live = store::live_revision(db).await?;
        let live_id = live.as_ref().map(|r| r.summary.id);
        if live_id != req.expected_live {
            return Err(ApplyError::Stale { live: live_id });
        }
        let info = validate_custom(&req.custom_yaml).map_err(ApplyError::Invalid)?;
        let rendered = render("", &req.custom_yaml);
        let hash = rendered_hash(&rendered);
        if hash == disk_hash && mode != RunMode::Import {
            if mode == RunMode::OverDrift {
                // The file already is what the live revision renders.
                self.finish().await?;
            }
            return Ok(ApplyResult {
                outcome: ApplyOutcome::Unchanged,
                revision: live.map(|r| r.summary),
                problems: Vec::new(),
                shoes_message: None,
            });
        }
        // What shoes runs: the live revision, not a hand edit it never read.
        // With none (a fresh install whose file was edited), it runs what
        // the file held at the start, which the panel's empty file stands for.
        let running = match (&live, drifted) {
            (Some(r), true) => Running {
                text: r.rendered_yaml.clone(),
                name: "the live revision",
            },
            (None, true) => Running {
                text: render("", ""),
                name: "the empty configuration",
            },
            (_, false) => Running {
                text: disk.clone(),
                name: "the previous file",
            },
        };
        let id = store::insert_revision(
            db,
            NewRevision {
                actor: req.actor,
                message: req.message,
                custom_yaml: req.custom_yaml,
                rendered_yaml: rendered.clone(),
                rendered_hash: hash,
                outcome: Outcome::Pending,
                shoes_message: None,
                restored_from: req.restored_from,
            },
        )
        .await?;
        // An internal error after the swap (a database write, say) leaves
        // the new file on disk and shoes possibly running it, unconfirmed.
        // It is recorded as interrupted rather than guessed at; `finish`
        // then records whatever file is on disk, so nothing reads as drift.
        let attempted = self.attempt(id, &disk, &running, &rendered, &info).await;
        let recorded = match &attempted {
            Ok((outcome, _, message)) => {
                store::set_outcome(db, id, *outcome, message.clone()).await
            }
            Err(e) => {
                let note = format!("internal error: {e:#}");
                store::set_outcome(db, id, Outcome::Interrupted, Some(note)).await
            }
        };
        // Whatever failed above, the stored disk hash must match the file,
        // or every later apply would be refused as drift.
        let mut finished = self.finish().await;
        // Unless the hand edit being resolved is still there after a run
        // that didn't take: the drift stays for the operator to settle.
        let took = matches!(attempted, Ok((Outcome::Applied | Outcome::Unconfirmed, ..)));
        if let (true, false, Ok(()), Some(stored)) = (drifted, took, &finished, &stored_hash) {
            let now = read_or_empty(&self.path(PANEL_FILE)).await;
            if now.is_ok_and(|now| rendered_hash(&now) == disk_hash) {
                finished = self.keep_drift(stored).await;
            }
        }
        let (outcome, problems, shoes_message) = attempted?;
        recorded?;
        finished?;
        let revision = store::get_revision(db, id).await?.map(|r| r.summary);
        Ok(ApplyResult {
            outcome: outcome.into(),
            revision,
            problems,
            shoes_message,
        })
    }

    /// Puts back the stored hash of the file as the panel last wrote it, so a
    /// hand edit still on disk keeps showing as drift.
    async fn keep_drift(&self, stored: &str) -> anyhow::Result<()> {
        self.record_expected(stored).await?;
        self.refresh_live().await
    }

    /// Records the hash of whatever file is on disk now, prunes old
    /// revisions and refreshes the cached status.
    async fn finish(&self) -> anyhow::Result<()> {
        let disk = read_or_empty(&self.path(PANEL_FILE)).await?;
        let hash = rendered_hash(&disk);
        self.saw_disk(&hash);
        self.record_expected(&hash).await?;
        store::prune(&self.deps.db, store::KEEP_REVISIONS).await?;
        self.refresh_live().await
    }

    /// Records the hash of the file about to be on disk, before the rename
    /// that puts it there, so `status()` doesn't report our own swap as drift.
    /// Memory is updated even when the database write fails (see
    /// `record_expected`), so a rollback is never reported as drift.
    async fn expect_disk(&self, hash: &str) -> anyhow::Result<()> {
        self.saw_disk(hash);
        self.record_expected(hash).await
    }

    /// Check, swap, trigger, confirm, roll back. `old` is the file on disk,
    /// `running` what shoes runs (they differ over a hand edit). Returns the
    /// outcome, the problems (for `check_failed`) and shoes' message.
    async fn attempt(
        &self,
        id: i64,
        old: &str,
        running: &Running,
        rendered: &str,
        info: &CustomInfo,
    ) -> anyhow::Result<(Outcome, Vec<Problem>, Option<String>)> {
        let candidate = match self.shoes_check(rendered, info).await? {
            Ok(candidate) => candidate,
            Err(problem) => {
                let message = problem.message.clone();
                return Ok((Outcome::CheckFailed, vec![problem], Some(message)));
            }
        };
        let main = read_or_empty(&self.path(MAIN_FILE)).await?;
        let sup = &self.deps.supervisor;
        let restart = super::impact::impact(&running.text, rendered, &main).kind
            == ImpactKind::Restart
            || sup.status().state != ShoesState::Ready;
        // An earlier run's late answer goes to that run, not this one. A
        // restart can't be confused by it, so only a reload waits for it.
        self.settle_outstanding(!restart).await;
        let (old_hash, new_hash) = (rendered_hash(old), rendered_hash(rendered));
        let had_prev = self.swap(&candidate.0, &new_hash, &old_hash).await?;

        // Subscribe before triggering, so no answer is missed.
        let mut rx = sup.subscribe();
        let confirm = if !restart && sup.reload().is_ok() {
            let exit = |code| exit_message(sup, code);
            let confirm = await_reload(&mut rx, self.timing.confirm_timeout, &exit).await?;
            self.leave_outstanding(&confirm, Some(id), rx);
            confirm
        } else {
            self.restart(Some(id)).await?
        };
        Ok(match confirm {
            Confirm::Ready => (Outcome::Applied, Vec::new(), None),
            Confirm::Silent => (
                Outcome::Unconfirmed,
                Vec::new(),
                Some(format!(
                    "shoes did not confirm the change within {}; it may be running the new file",
                    human(self.timing.confirm_timeout)
                )),
            ),
            Confirm::Rejected(msg) => {
                self.restore(had_prev, &old_hash).await?;
                (Outcome::Rejected, Vec::new(), Some(msg))
            }
            Confirm::SpawnFailed(msg) => {
                // A missing binary won't start whatever the file says.
                self.restore(had_prev, &old_hash).await?;
                (Outcome::FailedRestored, Vec::new(), Some(msg))
            }
            Confirm::Died(msg) => {
                // shoes is down and restarts on whatever is on disk. Over a
                // hand edit, `.prev` holds that edit, which shoes never ran:
                // restart on what it was running instead. The edit is kept
                // as this run's revision text.
                // `.prev` (the edit) goes once the file is written: the edit
                // is in History, and a `.prev` of it would only mislead.
                let over_drift = old != running.text;
                if over_drift {
                    self.write_panel(&running.text).await?;
                    match tokio::fs::remove_file(self.path(PREV_FILE)).await {
                        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                            eprintln!("removing panel.shoes.yaml.prev: {e}");
                        }
                        _ => {}
                    }
                } else {
                    self.restore(had_prev, &old_hash).await?;
                }
                let after = match self.restart(None).await? {
                    Confirm::Ready => "Servers ready".to_string(),
                    Confirm::Silent => format!(
                        "no Servers ready within {}",
                        human(self.timing.confirm_timeout)
                    ),
                    Confirm::Died(e) | Confirm::SpawnFailed(e) | Confirm::Rejected(e) => {
                        format!("shoes failed again: {e}")
                    }
                };
                let previous = if over_drift {
                    running.name
                } else {
                    "the previous file"
                };
                let msg = format!("{msg}; restarted on {previous}: {after}");
                (Outcome::FailedRestored, Vec::new(), Some(msg))
            }
        })
    }

    /// Restarts shoes and waits for the new child's answer. `revision` is
    /// the one a late `Servers ready` would confirm, if any.
    async fn restart(&self, revision: Option<i64>) -> anyhow::Result<Confirm> {
        let sup = &self.deps.supervisor;
        // Subscribe first, so no answer is missed.
        let mut rx = sup.subscribe();
        let killed = sup.restart_now();
        let exit = |code| exit_message(sup, code);
        let confirm = await_restart(&mut rx, self.timing.confirm_timeout, killed, &exit).await?;
        self.leave_outstanding(&confirm, revision, rx);
        Ok(confirm)
    }

    /// After a silent run, keeps its event stream: shoes may still answer,
    /// and that answer is this run's, not the next one's.
    fn leave_outstanding(
        &self,
        confirm: &Confirm,
        revision: Option<i64>,
        rx: broadcast::Receiver<SupervisorEvent>,
    ) {
        if matches!(confirm, Confirm::Silent) {
            *lock(&self.outstanding) = Some(Outstanding { revision, rx });
        }
    }

    /// Takes the answer an earlier silent run may still get: what arrived
    /// since, or (with `wait`) what arrives within `late_confirm_grace`. A
    /// `Servers ready` confirms that run's revision (`applied`), a rejection
    /// marks it `rejected`; its file is left alone, as this run replaces it.
    /// Anything else (a restart, an exit, nothing) leaves it `unconfirmed`.
    async fn settle_outstanding(&self, wait: bool) {
        let Some(mut late) = lock(&self.outstanding).take() else {
            return;
        };
        let grace = if wait {
            self.timing.late_confirm_grace
        } else {
            Duration::ZERO
        };
        let deadline = Instant::now() + grace;
        let verdict = loop {
            // A past deadline still yields what's already buffered.
            let Ok(Some(event)) = next_event(&mut late.rx, deadline).await else {
                break None;
            };
            match event {
                SupervisorEvent::Output(OutputEvent::Ready) => {
                    break Some((
                        Outcome::Applied,
                        "shoes confirmed this change after the confirm timeout".to_owned(),
                    ));
                }
                SupervisorEvent::Output(OutputEvent::RejectedRetained(m)) => {
                    break Some((
                        Outcome::Rejected,
                        format!(
                            "Reload rejected after the confirm timeout; current servers retained: {m}"
                        ),
                    ));
                }
                SupervisorEvent::Output(OutputEvent::RejectedRestored(m)) => {
                    break Some((
                        Outcome::Rejected,
                        format!(
                            "Reload rejected after the confirm timeout; previous servers restored: {m}"
                        ),
                    ));
                }
                SupervisorEvent::Output(OutputEvent::Other) => {}
                _ => break None,
            }
        };
        if let (Some(id), Some((outcome, message))) = (late.revision, verdict) {
            if let Err(e) = store::set_outcome(&self.deps.db, id, outcome, Some(message)).await {
                eprintln!("recording the late answer for revision {id} failed: {e:#}");
            }
            if let Err(e) = self.refresh_live().await {
                eprintln!("refreshing the live revision failed: {e:#}");
            }
        }
    }

    /// Moves the live file to `.prev` and the candidate into place. Returns
    /// whether there was a live file.
    async fn swap(&self, candidate: &Path, new_hash: &str, old_hash: &str) -> anyhow::Result<bool> {
        let (panel, prev) = (self.path(PANEL_FILE), self.path(PREV_FILE));
        self.expect_disk(new_hash).await?;
        let had_prev = match tokio::fs::rename(&panel, &prev).await {
            Ok(()) => true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
            Err(e) => {
                self.expect_disk(old_hash).await?;
                return Err(e).context("moving panel.shoes.yaml to .prev");
            }
        };
        if let Err(e) = tokio::fs::rename(candidate, &panel).await {
            if had_prev {
                // The file first: a database error must not keep it away.
                let _ = tokio::fs::rename(&prev, &panel).await;
                self.expect_disk(old_hash).await?;
            }
            return Err(e).context("moving the candidate into place");
        }
        Ok(had_prev)
    }

    /// Puts `.prev` back (or an empty config when there was no file).
    async fn restore(&self, had_prev: bool, old_hash: &str) -> anyhow::Result<()> {
        // The hash is recorded before the file moves, so `status()` doesn't
        // see our own rollback as drift. Should recording it fail, the
        // rollback happens all the same: the new file must not stay.
        let panel = self.path(PANEL_FILE);
        if had_prev {
            let expected = self.expect_disk(old_hash).await;
            tokio::fs::rename(self.path(PREV_FILE), &panel)
                .await
                .context("restoring panel.shoes.yaml.prev")?;
            expected
        } else {
            self.write_panel(&render("", "")).await
        }
    }

    /// Writes `text` as `panel.shoes.yaml` (0600), recording its hash first
    /// so `status()` doesn't see the write as drift. A failed hash write
    /// doesn't stop the file write.
    async fn write_panel(&self, text: &str) -> anyhow::Result<()> {
        let expected = self.expect_disk(&rendered_hash(text)).await;
        let write = async {
            let mut f = private_file(&self.path(PANEL_FILE)).await?;
            f.write_all(text.as_bytes()).await?;
            f.sync_all().await
        };
        write.await.context("writing panel.shoes.yaml")?;
        expected
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_rendered_leaves_the_entries() {
        let custom = "- address: 127.0.0.1:1080\n  protocol:\n    type: socks\n";
        assert_eq!(strip_rendered(&render("", custom)), custom);
        assert_eq!(strip_rendered(&render("", "")), "");
        assert_eq!(strip_rendered(&format!("{HEADER}\n{MARKER}")), "");
        // Hand-written text without the panel's lines stays as it is.
        let text = format!("# mine\n{custom}");
        assert_eq!(strip_rendered(&text), text);
        // A marker that doesn't follow the header is the operator's text.
        let text = format!("{custom}{MARKER}\n");
        assert_eq!(strip_rendered(&text), text);
    }
}
