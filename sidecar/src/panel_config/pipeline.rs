//! The apply pipeline: one worker task that owns `panel.shoes.yaml`. Each run
//! checks the candidate with `shoes check`, swaps it in, reloads (or restarts)
//! shoes, confirms the result from shoes' own output and rolls back when shoes
//! refused it. It never reports success that shoes didn't confirm.

use std::collections::HashSet;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use anyhow::{Context, anyhow};
use tokio::io::AsyncWriteExt;
use tokio::sync::{Semaphore, broadcast, mpsc, oneshot, watch};
use tokio::task::JoinHandle;
use tokio::time::Instant;

use super::check::{Candidate, Checker, human, remove_stale_candidates};
use super::confirm::{Confirm, await_reload, await_restart, exit_message, late_answer};
use super::disk::DiskState;
use super::files::{private_file, read_or_empty};
use super::managed::{ManagedEntry, render_managed, yaml_items};
use super::names::name_clashes;
use super::remote::{self, StubFile};
use super::render::{
    CustomInfo, HEADER, MARKER, redact_main_yaml, render, rendered_hash, validate_custom,
};
use super::store::{self, NewRevision};
use super::{
    ApplyOutcome, ApplyResult, CheckResult, ConfigStatus, ConfigView, DriftView, ImpactKind,
    Outcome, Problem, ProblemSource, SCHEMA_VERSION, UsersApply, UsersState,
};
use crate::db::Db;
use crate::supervisor::{ApplyWindow, ShoesState, Supervisor, SupervisorEvent};
use crate::user_listeners::{self, Door};
use crate::users::{self, Access};
use crate::{accounts, clients};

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
    /// After a run ended `unconfirmed`, how long the next run first waits
    /// for that earlier run's late answer before it reads any state.
    pub late_confirm_grace: Duration,
    /// The confirm timeout of an apply that downloads a remote rule source:
    /// shoes gives a download 120 s (src/rule_updater/mod.rs:27-33 at
    /// v0.3.7).
    pub download_confirm_timeout: Duration,
    /// With a remote rule source in the old or the new file, how long a
    /// reload's `Servers ready` waits for a second answer (see
    /// `Inner::confirm_reload`).
    pub reload_settle: Duration,
}

impl PipelineTiming {
    pub fn production(batch_window: Duration) -> Self {
        Self {
            check_timeout: Duration::from_secs(15),
            confirm_timeout: Duration::from_secs(30),
            batch_window,
            disk_poll: Duration::from_secs(2),
            late_confirm_grace: Duration::from_secs(2),
            download_confirm_timeout: Duration::from_secs(150),
            reload_settle: Duration::from_secs(2),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Urgency {
    /// Runs at once, or right after the current run (the editor's Apply).
    Now,
    /// Waits for `batch_window` without new batched requests, then runs once
    /// with the latest one (changes of users, spec 31).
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
    /// The form-managed rows to apply; `None` keeps the live revision's
    /// (none without a live revision).
    pub managed: Option<Vec<ManagedEntry>>,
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
    Resolve {
        how: DriftResolution,
        actor: String,
    },
    Reload {
        expected_live: Option<i64>,
    },
    /// Users changed: the live revision again, with them as they are now.
    Users {
        urgency: Urgency,
        /// Not a change: the check each minute.
        retry: bool,
    },
}

impl Work {
    fn urgency(&self) -> Urgency {
        match self {
            Work::Apply(req) => req.urgency,
            Work::Users { urgency, .. } => *urgency,
            Work::Resolve { .. } | Work::Reload { .. } => Urgency::Now,
        }
    }
}

struct Job {
    work: Work,
    reply: oneshot::Sender<Reply>,
    /// When `submit` queued it; a batch's cap counts from its first job's.
    arrived: Instant,
}

/// What a late answer would settle.
enum Settles {
    /// After a reload or a rollback restart: it only needs to be kept from
    /// the next run.
    Nothing,
    Revision(i64),
    /// A change of users, in the live revision's file: the text shoes ran
    /// before it.
    Users {
        live: i64,
        before: String,
    },
}

/// Whether shoes runs the users as they are.
#[derive(Default)]
struct UsersSync {
    /// Changes queued or running.
    waiting: u32,
    /// Why the last one isn't running.
    error: Option<String>,
    /// The hash of the file it made, when shoes refused that.
    refused: Option<String>,
}

/// The event stream of a run that ended silent, whose answer may still come.
struct Outstanding {
    settles: Settles,
    rx: broadcast::Receiver<SupervisorEvent>,
    /// The run's apply window, kept open until the late answer is taken, so
    /// the supervisor still treats that answer as asked for.
    _window: ApplyWindow,
}

struct Inner {
    deps: PipelineDeps,
    outstanding: Mutex<Option<Outstanding>>,
    timing: PipelineTiming,
    disk: DiskState,
    /// The live revision and its outcome, for `status()`.
    live: Mutex<Option<(i64, Outcome)>>,
    users: Mutex<UsersSync>,
    /// See [`Pipeline::doors`].
    doors: watch::Sender<HashSet<Door>>,
    /// See [`Pipeline::runs_done`].
    runs_done: watch::Sender<u64>,
    check_permit: Semaphore,
}

#[derive(Clone)]
pub struct Pipeline {
    inner: Arc<Inner>,
    tx: mpsc::UnboundedSender<Job>,
}

impl Pipeline {
    /// Reconciles the stored state with the disk, then starts the worker.
    pub async fn start(deps: PipelineDeps, timing: PipelineTiming) -> anyhow::Result<Pipeline> {
        let disk = DiskState::new(deps.config_dir.join(PANEL_FILE));
        let inner = Arc::new(Inner {
            deps,
            timing,
            disk,
            live: Mutex::new(None),
            outstanding: Mutex::new(None),
            users: Mutex::default(),
            doors: watch::Sender::default(),
            runs_done: watch::Sender::default(),
            check_permit: Semaphore::new(1),
        });
        inner.reconcile().await?;
        let (tx, rx) = mpsc::unbounded_channel();
        tokio::spawn(worker(inner.clone(), rx));
        tokio::spawn(poll_disk(Arc::downgrade(&inner)));
        Ok(Pipeline { inner, tx })
    }

    /// Validates and `shoes check`s a candidate without applying it. One check
    /// runs at a time; others wait their turn. A check is cancelled only when
    /// its own caller drops this future (as when the server notices the client
    /// hung up), which kills its `shoes check` and frees the turn.
    /// Checks from other tabs or sessions never cancel each other.
    /// `managed: None` checks with the live revision's rows.
    pub async fn check(
        &self,
        custom_yaml: &str,
        managed: Option<Vec<ManagedEntry>>,
    ) -> anyhow::Result<CheckResult> {
        let inner = self.inner.clone();
        let custom = custom_yaml.to_owned();
        let mut task = AbortOnDrop(tokio::spawn(async move {
            let _permit = inner.check_permit.acquire().await?;
            inner.check_only(&custom, managed).await
        }));
        match (&mut task.0).await {
            Ok(res) => res,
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

    /// Reloads shoes on the live file, unchanged: `shoes check`, SIGHUP and
    /// confirm, as an apply does, but with no revision. It's for files shoes
    /// reads that the hub doesn't write (rule sets, PEM paths), which
    /// `--no-reload` keeps shoes from watching. Runs in the worker, so it is
    /// serialised with applies; a hand-edited file is `Drift`, and an
    /// `expected_live` that isn't live is `Stale`. The result carries the
    /// live revision.
    pub async fn reload(&self, expected_live: Option<i64>) -> Result<ApplyResult, ApplyError> {
        self.submit(Work::Reload { expected_live }).await
    }

    /// Users changed: queues an apply of them (spec 31). It makes no
    /// revision; [`Pipeline::users_apply`] says how it went.
    pub fn sync_users(&self, urgency: Urgency) {
        lock(&self.inner.users).waiting += 1;
        let this = self.clone();
        tokio::spawn(async move {
            let work = Work::Users {
                urgency,
                retry: false,
            };
            if let Err(e) = this.submit(work).await {
                eprintln!("applying a change of users: {e}");
            }
            lock(&this.inner.users).waiting -= 1;
        });
    }

    /// Applies the users as they are now, if shoes doesn't run them so and
    /// hasn't just refused it.
    pub async fn retry_users(&self) {
        let work = Work::Users {
            urgency: Urgency::Now,
            retry: true,
        };
        // The reason is kept for `users_apply`.
        let _ = self.submit(work).await;
    }

    /// What users' connections come in by, as shoes runs
    /// ([`user_listeners::doors`]).
    pub fn doors(&self) -> watch::Receiver<HashSet<Door>> {
        self.inner.doors.subscribe()
    }

    /// Changes when a run ends, whatever came of it: the config, or the
    /// files it names, may not be what they were.
    pub fn runs_done(&self) -> watch::Receiver<u64> {
        self.inner.runs_done.subscribe()
    }

    /// Where relative paths in the config start.
    pub fn config_dir(&self) -> &Path {
        &self.inner.deps.config_dir
    }

    pub fn users_apply(&self) -> UsersApply {
        let sync = lock(&self.inner.users);
        match (&sync.error, sync.waiting) {
            (_, 1..) => UsersApply {
                state: UsersState::Pending,
                message: None,
            },
            (Some(e), 0) => UsersApply {
                state: UsersState::Failed,
                message: Some(e.clone()),
            },
            (None, 0) => UsersApply {
                state: UsersState::Done,
                message: None,
            },
        }
    }

    async fn submit(&self, work: Work) -> Reply {
        let (reply, rx) = oneshot::channel();
        self.tx
            .send(Job {
                work,
                reply,
                arrived: Instant::now(),
            })
            .map_err(|_| anyhow!("the apply worker stopped"))?;
        rx.await
            .map_err(|_| anyhow!("the apply worker stopped mid-run"))?
    }

    pub async fn view(&self) -> anyhow::Result<ConfigView> {
        let inner = &self.inner;
        let live = store::live_revision(&inner.deps.db).await?;
        let generation = inner.disk.generation();
        let disk = read_or_empty(&inner.path(PANEL_FILE)).await?;
        let disk_hash = rendered_hash(&disk);
        inner.disk.offer(generation, Some(disk_hash.clone()));
        let drift = inner.disk.expected().is_some_and(|h| h != disk_hash);
        let main_yaml = redact_main_yaml(&read_or_empty(&inner.path(MAIN_FILE)).await?);
        let (live, custom_yaml, managed, rendered_yaml) = match live {
            Some(r) => (Some(r.summary), r.custom_yaml, r.managed, r.rendered_yaml),
            None => (None, String::new(), Vec::new(), disk),
        };
        Ok(ConfigView {
            live,
            custom_yaml,
            managed,
            rendered_yaml,
            main_yaml,
            drift,
            schema_version: SCHEMA_VERSION.to_string(),
        })
    }

    /// The file as the panel last wrote it beside the one on disk, for an
    /// operator who has to choose. `None` when nothing drifted.
    pub async fn drift(&self) -> anyhow::Result<Option<DriftView>> {
        let inner = &self.inner;
        let live = store::live_revision(&inner.deps.db).await?;
        let generation = inner.disk.generation();
        let on_disk = read_or_empty(&inner.path(PANEL_FILE)).await?;
        let hash = rendered_hash(&on_disk);
        inner.disk.offer(generation, Some(hash.clone()));
        if inner.disk.expected().is_none_or(|h| h == hash) {
            return Ok(None);
        }
        let written = live.map_or_else(|| render("", ""), |r| r.rendered_yaml);
        Ok(Some(DriftView { written, on_disk }))
    }

    /// The live revision and its outcome, and whether the disk drifted.
    /// Answers from memory: the disk is looked at every `disk_poll` (and by
    /// `view()` and every run), so a hand edit shows within a poll.
    pub fn status(&self) -> ConfigStatus {
        let live = *lock(&self.inner.live);
        let drift = self.inner.disk.drift();
        ConfigStatus {
            live_revision: live.map(|(id, _)| id),
            outcome: live.map(|(_, o)| o),
            drift,
        }
    }
}

/// Whether shoes runs what the apply made.
fn took(outcome: ApplyOutcome) -> bool {
    matches!(
        outcome,
        ApplyOutcome::Applied | ApplyOutcome::Unconfirmed | ApplyOutcome::Unchanged
    )
}

/// A checked candidate, and whether applying it downloads (see
/// `Inner::shoes_check`).
struct Checked {
    candidate: Candidate,
    downloads: bool,
}

/// What `shoes check` needs beside the rendered text.
struct CheckInput<'a> {
    plan: Option<&'a StubPlan>,
    info: &'a CustomInfo,
    managed_items: u32,
}

/// What a stub check renders from: the rows and the custom text of a
/// request whose rows have a remote rule source.
struct StubPlan {
    rows: Vec<ManagedEntry>,
    custom: String,
}

impl StubPlan {
    fn of(rows: &[ManagedEntry], custom: &str) -> Option<Self> {
        remote::rows_have_remote(rows).then(|| StubPlan {
            rows: rows.to_vec(),
            custom: custom.to_owned(),
        })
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
        managed: Vec::new(),
    }
}

/// See [`user_listeners::port_clashes`].
fn port_clashes(full: &[ManagedEntry], custom: &str, main: &str) -> Vec<Problem> {
    if user_listeners::doors(full).is_empty() {
        return Vec::new();
    }
    let mut others = yaml_items(custom);
    others.extend(yaml_items(main));
    user_listeners::port_clashes(full, &others)
}

/// How many items the enabled rows render: one each.
fn managed_items(rows: &[ManagedEntry]) -> u32 {
    rows.iter().filter(|r| r.enabled).count() as u32
}

/// The custom entries of a hand-edited file: the text without the panel's
/// header line, its marker line, and the `[]` body of an empty render.
fn strip_rendered(disk: &str) -> String {
    let Some(after) = disk.strip_prefix(HEADER) else {
        return if disk.trim() == "[]" {
            String::new()
        } else {
            disk.to_owned()
        };
    };
    let body = match after.strip_prefix('\n') {
        Some(body) => body,
        None if after.is_empty() => after,
        // The header line has more text after it: not the panel's header.
        None => return disk.to_owned(),
    };
    // Drop the `# managed: N` comments and the first marker line; the managed
    // items stay, ahead of the custom text.
    let mut out = String::with_capacity(body.len());
    let mut marker_seen = false;
    for line in body.split_inclusive('\n') {
        let bare = line.trim_end_matches(['\n', '\r']);
        if !marker_seen && bare == MARKER {
            marker_seen = true;
            continue;
        }
        if !marker_seen && is_managed_comment(bare) {
            continue;
        }
        out.push_str(line);
    }
    if out.trim() == "[]" {
        String::new()
    } else {
        out
    }
}

fn is_managed_comment(line: &str) -> bool {
    line.strip_prefix("# managed: ")
        .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()))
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
        inner.disk.poll().await;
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
        let cap = job.arrived + window * BATCH_CAP_WINDOWS;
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
        // A change of users cut short leaves the live revision's own file.
        let live = store::live_revision(db).await?;
        let as_live = live.is_some_and(|r| rendered_hash(&r.rendered_yaml) == disk_hash);
        if import || as_live || !pending.is_empty() || store::disk_hash(db).await?.is_none() {
            store::set_disk_hash(db, &disk_hash).await?;
        }
        self.disk.load_expected(store::disk_hash(db).await?);
        self.disk.saw(&disk_hash);
        self.refresh_live().await
    }

    async fn handle(&self, work: Work) -> Reply {
        self.disk.set_in_run(true);
        let reply = self.handle_in_run(work).await;
        self.disk.set_in_run(false);
        self.runs_done.send_modify(|n| *n += 1);
        reply
    }

    async fn handle_in_run(&self, work: Work) -> Reply {
        self.disk.persist(&self.deps.db).await;
        // Before anything reads the live revision or the file, so this run
        // sees what shoes actually runs.
        self.settle_late().await?;
        let reply = match work {
            Work::Apply(req) => self.run(req, RunMode::Normal).await,
            Work::Resolve { how, actor } => self.resolve(how, &actor).await,
            Work::Reload { expected_live } => return self.reload(expected_live).await,
            Work::Users { retry, .. } => return self.sync_users(retry).await,
        };
        // An apply carries the users as they are.
        if reply.as_ref().is_ok_and(|r| took(r.outcome)) {
            self.users_synced();
        }
        reply
    }

    /// shoes runs `rows`.
    fn runs(&self, rows: &[ManagedEntry]) {
        let now = user_listeners::doors(rows);
        self.doors.send_if_modified(|was| {
            let changed = *was != now;
            *was = now;
            changed
        });
    }

    fn users_synced(&self) {
        let mut sync = lock(&self.users);
        sync.error = None;
        sync.refused = None;
    }

    /// See [`Pipeline::sync_users`]: renders the live revision with the users
    /// as they are now, and applies that as the same revision.
    async fn sync_users(&self, retry: bool) -> Reply {
        let reply = match self.run_users(retry).await {
            Ok(Some(res)) => Ok(res),
            // Just refused: `users_apply` still says why.
            Ok(None) => return Err(anyhow!("shoes refused this already").into()),
            Err(e) => Err(e),
        };
        let error = match &reply {
            Ok(res) if took(res.outcome) => {
                self.users_synced();
                return reply;
            }
            Ok(res) => res
                .shoes_message
                .clone()
                .unwrap_or_else(|| "shoes refused the change".into()),
            Err(e) => e.to_string(),
        };
        // One audit row a failure, not one a minute.
        let new = lock(&self.users).error.replace(error).is_none();
        if new {
            let now = accounts::now_secs();
            let db = &self.deps.db;
            if let Err(e) = accounts::audit(db, "system", "users_apply_failed", "", now).await {
                eprintln!("audit write failed for users_apply_failed: {e:#}");
            }
        }
        reply
    }

    /// `None` when `retry` would only make the file shoes just refused.
    async fn run_users(&self, retry: bool) -> Result<Option<ApplyResult>, ApplyError> {
        let db = &self.deps.db;
        let disk = read_or_empty(&self.path(PANEL_FILE)).await?;
        let disk_hash = rendered_hash(&disk);
        self.disk.saw(&disk_hash);
        if self.disk.expected().is_some_and(|h| h != disk_hash) {
            return Err(ApplyError::Drift);
        }
        let result = |outcome, revision, problems, shoes_message| ApplyResult {
            outcome,
            revision,
            problems,
            shoes_message,
        };
        // Without a live revision no listener is shared.
        let Some(live) = store::live_revision(db).await? else {
            return Ok(Some(result(
                ApplyOutcome::Unchanged,
                None,
                Vec::new(),
                None,
            )));
        };
        let id = live.summary.id;
        users::grant_missing(db, &live.managed).await?;
        let rows = users::with_users(&live.managed, &self.access(&live.managed).await?);
        let rendered = render(&render_managed(&rows), &live.custom_yaml);
        let hash = rendered_hash(&rendered);
        if hash == disk_hash {
            if live.rendered_yaml != rendered {
                store::set_rendered(db, id, &rendered, &hash).await?;
            }
            self.runs(&rows);
            let unchanged = ApplyOutcome::Unchanged;
            return Ok(Some(result(
                unchanged,
                Some(live.summary),
                Vec::new(),
                None,
            )));
        }
        if retry && lock(&self.users).refused.as_ref() == Some(&hash) {
            return Ok(None);
        }
        let info = validate_custom(&live.custom_yaml).map_err(ApplyError::Invalid)?;
        let running = Running {
            text: disk.clone(),
            name: "the previous file",
        };
        let plan = StubPlan::of(&rows, &live.custom_yaml);
        let settles = Settles::Users {
            live: id,
            before: disk.clone(),
        };
        let check = CheckInput {
            plan: plan.as_ref(),
            info: &info,
            managed_items: managed_items(&rows),
        };
        let attempted = self
            .attempt(settles, &disk, &running, &rendered, check)
            .await;
        let recorded = match &attempted {
            Ok((Outcome::Applied | Outcome::Unconfirmed, ..)) => {
                self.runs(&rows);
                store::set_rendered(db, id, &rendered, &hash).await
            }
            Ok(_) => {
                lock(&self.users).refused = Some(hash);
                Ok(())
            }
            Err(_) => Ok(()),
        };
        // As in an apply: the stored hash must match the file, whatever failed.
        let finished = self.finish().await;
        let (outcome, problems, message) = attempted?;
        recorded?;
        finished?;
        Ok(Some(result(
            outcome.into(),
            Some(live.summary),
            problems,
            message,
        )))
    }

    /// What users have, if one of `rows` is shared with them.
    async fn access(&self, rows: &[ManagedEntry]) -> anyhow::Result<Access> {
        if rows.iter().all(|r| r.users.is_none()) {
            return Ok(Access::default());
        }
        users::access(&self.deps.db).await
    }

    /// Settles an earlier silent run's late answer (see `settle_outstanding`).
    /// After a late rejection, shoes runs the revision now live, not the
    /// rejected file on disk: that revision's text (the empty file when none
    /// is live) is written back, so every later step compares against, and
    /// rolls back to, what shoes runs. Over a hand edit the disk is left
    /// alone, as the edit lives only there.
    async fn settle_late(&self) -> anyhow::Result<()> {
        if self.settle_outstanding().await != Some(Outcome::Rejected) {
            return Ok(());
        }
        let disk = read_or_empty(&self.path(PANEL_FILE)).await?;
        let disk_hash = rendered_hash(&disk);
        self.disk.saw(&disk_hash);
        if self.disk.expected().is_some_and(|h| h != disk_hash) {
            return Ok(());
        }
        let text = store::live_revision(&self.deps.db)
            .await?
            .map(|r| r.rendered_yaml)
            .unwrap_or_else(|| render("", ""));
        if rendered_hash(&text) != disk_hash {
            self.write_panel(&text).await?;
        }
        Ok(())
    }

    /// Runs a batch once, with its latest request. Each request's own
    /// `expected_live` is checked first: a stale one gets `Stale`, and the
    /// rest get the run's result.
    async fn run_batch(&self, batch: Vec<Job>) {
        // A late answer first, so the stale check sees the live revision the
        // run will see.
        self.disk.set_in_run(true);
        let settled = self.settle_late().await;
        self.disk.set_in_run(false);
        if let Err(e) = settled {
            let err: Reply = Err(ApplyError::Internal(e));
            for job in batch {
                let _ = job.reply.send(dup(&err));
            }
            return;
        }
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
                Work::Resolve { .. } | Work::Users { .. } => live,
                Work::Reload { expected_live } => *expected_live,
            };
            if expected == live {
                current.push(job);
            } else {
                let _ = job.reply.send(Err(ApplyError::Stale { live }));
            }
        }
        // An apply carries the users, not the other way round.
        let apply = current
            .iter()
            .rposition(|j| matches!(j.work, Work::Apply(_)));
        let Some(at) = apply.or(current.len().checked_sub(1)) else {
            return;
        };
        let last = current.remove(at);
        let result = self.handle(last.work).await;
        for job in current {
            let _ = job.reply.send(dup(&result));
        }
        let _ = last.reply.send(result);
    }

    async fn resolve(&self, how: DriftResolution, actor: &str) -> Reply {
        let db = &self.deps.db;
        let disk = read_or_empty(&self.path(PANEL_FILE)).await?;
        self.disk.saw(&rendered_hash(&disk));
        if self.disk.expected() == Some(rendered_hash(&disk)) {
            return Err(ApplyError::NoDrift);
        }
        match how {
            DriftResolution::Import => {
                let live = store::live_revision(db).await?;
                let rows = live.as_ref().map_or(&[][..], |r| r.managed.as_slice());
                if rows.iter().any(|r| r.users.is_some()) {
                    // The file holds the users' access, which would become
                    // the operator's own text, out of the users' reach.
                    return Err(ApplyError::Invalid(vec![Problem {
                        source: ProblemSource::Rules,
                        line: None,
                        entry: None,
                        message: "The file can't be imported while a listener is shared with users: overwrite it, and make the change in the panel".into(),
                    }]));
                }
                let req = ApplyRequest {
                    custom_yaml: strip_rendered(&disk),
                    message: "Imported from disk after a hand edit".to_owned(),
                    actor: actor.to_owned(),
                    expected_live: live.map(|r| r.summary.id),
                    urgency: Urgency::Now,
                    restored_from: None,
                    // The file's managed items come back as custom text.
                    managed: Some(Vec::new()),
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
                    // Before `expected_live`, which moves `live` out.
                    managed: Some(live.as_ref().map(|r| r.managed.clone()).unwrap_or_default()),
                    expected_live: live.map(|r| r.summary.id),
                    urgency: Urgency::Now,
                    restored_from: None,
                };
                self.run(req, RunMode::OverDrift).await
            }
        }
    }

    /// See [`Pipeline::reload`]. Nothing on disk changes, so a refused
    /// reload needs no rollback: shoes keeps the servers it has.
    async fn reload(&self, expected_live: Option<i64>) -> Reply {
        let db = &self.deps.db;
        let disk = read_or_empty(&self.path(PANEL_FILE)).await?;
        let disk_hash = rendered_hash(&disk);
        self.disk.saw(&disk_hash);
        if self.disk.expected().is_some_and(|h| h != disk_hash) {
            return Err(ApplyError::Drift);
        }
        let live = store::live_revision(db).await?;
        let live_id = live.as_ref().map(|r| r.summary.id);
        if live_id != expected_live {
            return Err(ApplyError::Stale { live: live_id });
        }
        let custom = live.as_ref().map_or("", |r| r.custom_yaml.as_str());
        let rows = live.as_ref().map_or(&[][..], |r| r.managed.as_slice());
        let items = managed_items(&users::with_users(rows, &self.access(rows).await?));
        let info = validate_custom(custom).map_err(ApplyError::Invalid)?;
        let revision = live.map(|r| r.summary);
        // The candidate is a copy of the live file; dropping it removes it.
        if let Err(problem) = self.shoes_check(&disk, None, &info, items).await? {
            let message = problem.message.clone();
            return Ok(ApplyResult {
                outcome: ApplyOutcome::CheckFailed,
                revision,
                problems: vec![problem],
                shoes_message: Some(message),
            });
        }
        let sup = &self.deps.supervisor;
        // As in an apply: shoes' own refresh reload answers like this one.
        let main = read_or_empty(&self.path(MAIN_FILE)).await?;
        let settle = remote::mentions_remote(&disk) || remote::mentions_remote(&main);
        let window = sup.apply_window();
        let mut rx = sup.subscribe();
        let confirm = if sup.status().state == ShoesState::Ready && sup.reload().is_ok() {
            let exit = |code| exit_message(sup, code);
            let timeout = self.timing.confirm_timeout;
            let (confirm, _) = self
                .confirm_reload(&mut rx, timeout, settle, &exit, None)
                .await?;
            // A late answer settles no revision; it's only kept from the next run.
            self.leave_outstanding(&confirm, Settles::Nothing, rx, window);
            confirm
        } else {
            drop(window);
            self.restart(Settles::Nothing, self.timing.confirm_timeout)
                .await?
        };
        let (outcome, shoes_message) = match confirm {
            Confirm::Ready => (ApplyOutcome::Applied, None),
            Confirm::Silent => (
                ApplyOutcome::Unconfirmed,
                Some(format!(
                    "shoes did not confirm the reload within {}",
                    human(self.timing.confirm_timeout)
                )),
            ),
            Confirm::Rejected(msg) => (ApplyOutcome::Rejected, Some(msg)),
            // shoes is down; the supervisor restarts it on the same file.
            Confirm::Died(msg) | Confirm::SpawnFailed(msg) => {
                (ApplyOutcome::FailedRestored, Some(msg))
            }
        };
        Ok(ApplyResult {
            outcome,
            revision,
            problems: Vec::new(),
            shoes_message,
        })
    }

    async fn refresh_live(&self) -> anyhow::Result<()> {
        let live = store::live_revision(&self.deps.db)
            .await?
            .map(|r| (r.summary.id, r.summary.outcome));
        *lock(&self.live) = live;
        Ok(())
    }

    async fn check_only(
        &self,
        custom: &str,
        managed: Option<Vec<ManagedEntry>>,
    ) -> anyhow::Result<CheckResult> {
        let info = match validate_custom(custom) {
            Ok(info) => info,
            Err(problems) => {
                return Ok(CheckResult {
                    ok: false,
                    problems,
                    impact: None,
                    certificates: Vec::new(),
                });
            }
        };
        let live = store::live_revision(&self.deps.db).await?;
        let rows = match managed {
            Some(rows) => rows,
            None => live.as_ref().map(|r| r.managed.clone()).unwrap_or_default(),
        };
        let main_text = read_or_empty(&self.path(MAIN_FILE)).await?;
        let mut clashes = name_clashes(&rows, custom, &main_text);
        let access = self.access(&rows).await?;
        let full = users::with_users(&rows, &access);
        clashes.extend(users::clashes(&rows, &access));
        clashes.extend(port_clashes(&full, custom, &main_text));
        if !clashes.is_empty() {
            return Ok(CheckResult {
                ok: false,
                problems: clashes,
                impact: None,
                certificates: Vec::new(),
            });
        }
        let rows = full;
        let rendered = render(&render_managed(&rows), custom);
        let plan = StubPlan::of(&rows, custom);
        let downloads = match self
            .shoes_check(&rendered, plan.as_ref(), &info, managed_items(&rows))
            .await?
        {
            Ok(checked) => checked.downloads,
            Err(problem) => {
                return Ok(CheckResult {
                    ok: false,
                    problems: vec![problem],
                    impact: None,
                    certificates: Vec::new(),
                });
            }
        };
        let old = match live {
            Some(r) => r.rendered_yaml,
            None => read_or_empty(&self.path(PANEL_FILE)).await?,
        };
        let main = read_or_empty(&self.path(MAIN_FILE)).await?;
        let mut impact = super::impact::impact(&old, &rendered, &main);
        impact.downloads = downloads;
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
            certificates: Vec::new(),
        })
    }

    /// Writes `rendered` as a candidate and runs `shoes check` on it. On
    /// success the candidate is returned for the swap; otherwise it's removed
    /// and the problem returned.
    ///
    /// When shoes refuses only because a remote rule source has no cached
    /// copy, and the managed rows have remote sources (`plan`), the rows are
    /// checked again with every remote source swapped for an empty local
    /// file. That passing, the candidate is the real text, unchecked as far
    /// as those sources go, and `downloads` is set: shoes fetches them when
    /// it loads the file.
    async fn shoes_check(
        &self,
        rendered: &str,
        plan: Option<&StubPlan>,
        info: &CustomInfo,
        managed_items: u32,
    ) -> anyhow::Result<Result<Checked, Problem>> {
        let main_file = self.path(MAIN_FILE);
        let checker = Checker {
            shoes_bin: &self.deps.shoes_bin,
            config_dir: &self.deps.config_dir,
            main_file: &main_file,
            timeout: self.timing.check_timeout,
            managed_items,
        };
        let problem = match checker.run(rendered, info).await? {
            Ok(candidate) => {
                return Ok(Ok(Checked {
                    candidate,
                    downloads: false,
                }));
            }
            Err(problem) => problem,
        };
        let Some(plan) = plan.filter(|_| problem.message.contains(remote::UNCACHED)) else {
            return Ok(Err(problem));
        };
        // shoes wants an absolute path for a source named in a file it
        // didn't declare the directory of.
        let stub = StubFile(std::path::absolute(checker.candidate_path(".stub"))?);
        private_file(&stub.0)
            .await
            .with_context(|| format!("writing {}", stub.0.display()))?;
        let Some(rows) = remote::stub_rows(&plan.rows, &stub.0) else {
            return Ok(Err(problem));
        };
        let stubbed = render(&render_managed(&rows), &plan.custom);
        if let Err(problem) = checker.run(&stubbed, info).await? {
            return Ok(Err(problem));
        }
        Ok(Ok(Checked {
            candidate: checker.write(rendered).await?,
            downloads: true,
        }))
    }

    /// One apply run. Every check that can refuse the request happens here,
    /// in the worker, so it sees the state left by the previous run.
    async fn run(&self, mut req: ApplyRequest, mode: RunMode) -> Reply {
        let db = &self.deps.db;
        let disk = read_or_empty(&self.path(PANEL_FILE)).await?;
        let disk_hash = rendered_hash(&disk);
        self.disk.saw(&disk_hash);
        let stored_hash = self.disk.expected();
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
        let rows = match req.managed.take() {
            Some(rows) => rows,
            None => live.as_ref().map(|r| r.managed.clone()).unwrap_or_default(),
        };
        let main_text = read_or_empty(&self.path(MAIN_FILE)).await?;
        users::grant_missing(db, &rows).await?;
        let access = self.access(&rows).await?;
        // What is written; the revision keeps `rows`, without the users.
        let full = users::with_users(&rows, &access);
        let mut clashes = name_clashes(&rows, &req.custom_yaml, &main_text);
        clashes.extend(users::clashes(&rows, &access));
        clashes.extend(port_clashes(&full, &req.custom_yaml, &main_text));
        if !clashes.is_empty() {
            return Err(ApplyError::Invalid(clashes));
        }
        let rendered = render(&render_managed(&full), &req.custom_yaml);
        let plan = StubPlan::of(&full, &req.custom_yaml);
        let items = managed_items(&full);
        let hash = rendered_hash(&rendered);
        if hash == disk_hash && mode != RunMode::Import {
            let live_rows = live.as_ref().map_or(&[][..], |r| r.managed.as_slice());
            if rows != live_rows {
                // Notes and disabled rows don't render: the file stays as
                // it is, but the rows are the new desired state.
                return self.record_rows_only(req, rows, rendered, hash).await;
            }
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
                managed: rows,
            },
        )
        .await?;
        // An internal error after the swap (a database write, say) leaves
        // the new file on disk and shoes possibly running it, unconfirmed.
        // It is recorded as interrupted rather than guessed at; `finish`
        // then records whatever file is on disk, so nothing reads as drift.
        let attempted = self
            .attempt(
                Settles::Revision(id),
                &disk,
                &running,
                &rendered,
                CheckInput {
                    plan: plan.as_ref(),
                    info: &info,
                    managed_items: items,
                },
            )
            .await;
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
        if took {
            self.runs(&full);
        }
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

    /// Stores a revision whose rows changed but whose file is byte-identical
    /// to the one on disk, which shoes already runs: no write, no reload.
    async fn record_rows_only(
        &self,
        req: ApplyRequest,
        rows: Vec<ManagedEntry>,
        rendered: String,
        hash: String,
    ) -> Reply {
        let db = &self.deps.db;
        let id = store::insert_revision(
            db,
            NewRevision {
                actor: req.actor,
                message: req.message,
                custom_yaml: req.custom_yaml,
                rendered_yaml: rendered,
                rendered_hash: hash,
                outcome: Outcome::Applied,
                shoes_message: None,
                restored_from: req.restored_from,
                managed: rows,
            },
        )
        .await?;
        self.finish().await?;
        let revision = store::get_revision(db, id).await?.map(|r| r.summary);
        Ok(ApplyResult {
            outcome: ApplyOutcome::Applied,
            revision,
            problems: Vec::new(),
            shoes_message: None,
        })
    }

    /// Puts back the stored hash of the file as the panel last wrote it, so a
    /// hand edit still on disk keeps showing as drift.
    async fn keep_drift(&self, stored: &str) -> anyhow::Result<()> {
        self.disk.record_expected(&self.deps.db, stored).await?;
        self.refresh_live().await
    }

    /// Records the hash of whatever file is on disk now, prunes old
    /// revisions and refreshes the cached status.
    async fn finish(&self) -> anyhow::Result<()> {
        let disk = read_or_empty(&self.path(PANEL_FILE)).await?;
        let hash = rendered_hash(&disk);
        self.disk.saw(&hash);
        self.disk.record_expected(&self.deps.db, &hash).await?;
        store::prune(&self.deps.db, store::KEEP_REVISIONS).await?;
        let now = accounts::now_secs();
        clients::prune(&self.deps.db, now - clients::UNUSED_SECS).await?;
        users::prune(&self.deps.db, now).await?;
        self.refresh_live().await
    }

    /// Records the hash of the file about to be on disk, before the rename
    /// that puts it there, so `status()` doesn't report our own swap as drift.
    /// Memory is updated even when the database write fails (see
    /// `record_expected`), so a rollback is never reported as drift.
    async fn expect_disk(&self, hash: &str) -> anyhow::Result<()> {
        self.disk.saw(hash);
        self.disk.record_expected(&self.deps.db, hash).await
    }

    /// Check, swap, trigger, confirm, roll back. `old` is the file on disk,
    /// `running` what shoes runs (they differ over a hand edit). Returns the
    /// outcome, the problems (for `check_failed`) and shoes' message.
    async fn attempt(
        &self,
        settles: Settles,
        old: &str,
        running: &Running,
        rendered: &str,
        check: CheckInput<'_>,
    ) -> anyhow::Result<(Outcome, Vec<Problem>, Option<String>)> {
        let CheckInput {
            plan,
            info,
            managed_items,
        } = check;
        let checked = match self
            .shoes_check(rendered, plan, info, managed_items)
            .await?
        {
            Ok(checked) => checked,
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
        let (old_hash, new_hash) = (rendered_hash(old), rendered_hash(rendered));
        let had_prev = self
            .swap(&checked.candidate.0, &new_hash, &old_hash)
            .await?;
        let timeout = if checked.downloads {
            self.timing.download_confirm_timeout
        } else {
            self.timing.confirm_timeout
        };
        // shoes with a remote source reloads on its own when one refreshes.
        let settle = [running.text.as_str(), rendered, main.as_str()]
            .iter()
            .any(|text| remote::mentions_remote(text));
        let mut reloaded_uncached = false;

        // The window and the subscription come before the signal, so no
        // answer is missed or taken as unprompted. A restart opens its own.
        let window = sup.apply_window();
        let mut rx = sup.subscribe();
        let confirm = if !restart && sup.reload().is_ok() {
            let exit = |code| exit_message(sup, code);
            // The real check passes once the cache holds every source.
            let recheck = checked.downloads.then_some((rendered, info, managed_items));
            let (confirm, uncached) = self
                .confirm_reload(&mut rx, timeout, settle, &exit, recheck)
                .await?;
            reloaded_uncached = uncached;
            self.leave_outstanding(&confirm, settles, rx, window);
            confirm
        } else {
            drop(window);
            self.restart(settles, timeout).await?
        };
        Ok(match confirm {
            Confirm::Ready => (Outcome::Applied, Vec::new(), None),
            Confirm::Silent if reloaded_uncached => (
                Outcome::Unconfirmed,
                Vec::new(),
                Some(format!(
                    "shoes reloaded, but {} later its rule cache has no copy of the remote rule source; it may be running the new file",
                    human(timeout)
                )),
            ),
            Confirm::Silent => (
                Outcome::Unconfirmed,
                Vec::new(),
                Some(format!(
                    "shoes did not confirm the change within {}; it may be running the new file",
                    human(timeout)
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
                // A database error while writing the file back doesn't stop
                // the rollback: it's kept and returned once shoes restarted.
                let over_drift = old != running.text;
                let written = if over_drift {
                    let written = self.write_panel(&running.text).await;
                    if self.disk_is(&running.text).await {
                        match tokio::fs::remove_file(self.path(PREV_FILE)).await {
                            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                                eprintln!("removing panel.shoes.yaml.prev: {e}");
                            }
                            _ => {}
                        }
                    }
                    written
                } else {
                    self.restore(had_prev, &old_hash).await
                };
                let restarted = self
                    .restart(Settles::Nothing, self.timing.confirm_timeout)
                    .await;
                written?;
                let after = match restarted? {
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

    /// shoes' answer to a SIGHUP, read past the answers that can't be it.
    ///
    /// shoes with a remote rule source reloads on its own when one refreshes,
    /// from the file on disk, and prints the same lines as for a SIGHUP; a SIGHUP
    /// that arrives meanwhile is handled next (src/process.rs:882-1019 at
    /// v0.3.7, one loop). So the first `Servers ready` after the signal may be
    /// that reload's, read from the old file. Two rules keep the outcome true:
    ///
    /// - while the apply downloads a source, a `Servers ready` counts only once
    ///   the cache holds it (shoes saves it before that line), which `recheck`,
    ///   the file's own `shoes check`, then passes; the wait goes on otherwise;
    /// - with `settle`, a `Servers ready` waits `reload_settle` for a second
    ///   answer, and a refusal or an exit then is the answer.
    ///
    /// Returns the answer, and whether a `Servers ready` was passed over for an
    /// empty cache.
    async fn confirm_reload(
        &self,
        rx: &mut broadcast::Receiver<SupervisorEvent>,
        timeout: Duration,
        settle: bool,
        exit_message: &(dyn Fn(Option<i32>) -> String + Sync),
        recheck: Option<(&str, &CustomInfo, u32)>,
    ) -> anyhow::Result<(Confirm, bool)> {
        let deadline = Instant::now() + timeout;
        let mut uncached = false;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            match await_reload(rx, left, exit_message).await? {
                Confirm::Ready => {
                    let cached = match recheck {
                        Some((rendered, info, items)) => {
                            let checked = self.shoes_check(rendered, None, info, items);
                            checked.await?.is_ok()
                        }
                        None => true,
                    };
                    if cached {
                        break;
                    }
                    uncached = true;
                }
                other => return Ok((other, uncached)),
            }
        }
        if settle {
            let deadline = Instant::now() + self.timing.reload_settle;
            loop {
                let left = deadline.saturating_duration_since(Instant::now());
                match await_reload(rx, left, exit_message).await? {
                    Confirm::Silent => break,
                    Confirm::Ready => {}
                    other => return Ok((other, false)),
                }
            }
        }
        Ok((Confirm::Ready, false))
    }

    /// Whether the file on disk holds `text`.
    async fn disk_is(&self, text: &str) -> bool {
        read_or_empty(&self.path(PANEL_FILE))
            .await
            .is_ok_and(|t| t == text)
    }

    /// Restarts shoes and waits for the new child's answer. `settles` is
    /// what a late one would settle.
    async fn restart(&self, settles: Settles, timeout: Duration) -> anyhow::Result<Confirm> {
        let sup = &self.deps.supervisor;
        // Window and subscription first, so no answer is missed.
        let window = sup.apply_window();
        let mut rx = sup.subscribe();
        let killed = sup.restart_now();
        let exit = |code| exit_message(sup, code);
        let confirm = await_restart(&mut rx, timeout, killed, &exit).await?;
        self.leave_outstanding(&confirm, settles, rx, window);
        Ok(confirm)
    }

    /// After a silent run, keeps its event stream and its apply window:
    /// shoes may still answer, and that answer is this run's, not the next
    /// one's. Otherwise the window closes here, at the end of the confirm.
    fn leave_outstanding(
        &self,
        confirm: &Confirm,
        settles: Settles,
        rx: broadcast::Receiver<SupervisorEvent>,
        window: ApplyWindow,
    ) {
        if matches!(confirm, Confirm::Silent) {
            *lock(&self.outstanding) = Some(Outstanding {
                settles,
                rx,
                _window: window,
            });
        }
    }

    /// Takes the answer an earlier silent run may still get: what arrived
    /// since, or what arrives within `late_confirm_grace`. A `Servers ready`
    /// confirms that run's revision (`applied`), a rejection marks it
    /// `rejected`; either is audited as the system's. Anything else (a
    /// restart, an exit, nothing) leaves it `unconfirmed`. Returns the
    /// outcome recorded, if any.
    async fn settle_outstanding(&self) -> Option<Outcome> {
        let mut late = lock(&self.outstanding).take()?;
        let deadline = Instant::now() + self.timing.late_confirm_grace;
        let verdict = late_answer(&mut late.rx, deadline).await;
        let (outcome, message) = verdict?;
        let db = &self.deps.db;
        let id = match late.settles {
            Settles::Nothing => return None,
            Settles::Revision(id) => id,
            Settles::Users { live, before } => {
                if outcome == Outcome::Rejected {
                    let hash = rendered_hash(&before);
                    if let Err(e) = store::set_rendered(db, live, &before, &hash).await {
                        eprintln!("recording the late answer for a change of users: {e:#}");
                    }
                    lock(&self.users).error = Some(message);
                }
                return Some(outcome);
            }
        };
        if let Err(e) = store::set_outcome(db, id, outcome, Some(message)).await {
            eprintln!("recording the late answer for revision {id} failed: {e:#}");
        }
        let action = match outcome {
            Outcome::Applied => "config_applied",
            _ => "config_rejected",
        };
        let detail = format!("rev={id} confirmed late");
        if let Err(e) = accounts::audit(db, "system", action, &detail, accounts::now_secs()).await {
            eprintln!("audit write failed for {action}: {e:#}");
        }
        if let Err(e) = self.refresh_live().await {
            eprintln!("refreshing the live revision failed: {e:#}");
        }
        Some(outcome)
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

/// Aborts the spawned check when the caller stops waiting for it.
struct AbortOnDrop<T>(JoinHandle<T>);

impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) {
        self.0.abort();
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

    #[test]
    fn strip_rendered_of_a_hand_edit_without_managed_items() {
        let custom = "# mine\n- address: 127.0.0.1:1080\n  protocol:\n    type: socks\n";
        let file = format!("{HEADER}\n{MARKER}\n{custom}");
        assert_eq!(strip_rendered(&file), custom);
        // A second marker line is the operator's text.
        let file = format!("{HEADER}\n{MARKER}\n{custom}{MARKER}\n");
        assert_eq!(strip_rendered(&file), format!("{custom}{MARKER}\n"));
    }

    #[test]
    fn strip_rendered_drops_managed_comments_and_marker() {
        use crate::panel_config::managed::{ManagedEntry, render_managed};
        let rows = [
            ManagedEntry {
                user_ports: None,
                users: None,
                id: 3,
                enabled: true,
                note: String::new(),
                entry: serde_json::json!({"address": "0.0.0.0:443", "protocol": {"type": "socks"}}),
            },
            ManagedEntry {
                user_ports: None,
                users: None,
                id: 5,
                enabled: false,
                note: String::new(),
                entry: serde_json::json!({"address": "0.0.0.0:444"}),
            },
        ];
        let managed = render_managed(&rows);
        let custom = "# mine\n- address: 127.0.0.1:1080\n  protocol:\n    type: socks\n";
        let stripped = strip_rendered(&render(&managed, custom));
        assert_eq!(
            stripped,
            format!("{}{custom}", managed.replace("# managed: 3\n", ""))
        );
        assert!(!stripped.contains("# managed:"));
        // Managed rows only: no marker, same rule.
        assert_eq!(
            strip_rendered(&render(&managed, "")),
            managed.replace("# managed: 3\n", "")
        );
    }
}
