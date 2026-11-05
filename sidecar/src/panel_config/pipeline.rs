//! The apply pipeline: one worker task that owns `panel.shoes.yaml`. Each run
//! checks the candidate with `shoes check`, swaps it in, reloads (or restarts)
//! shoes, confirms the result from shoes' own output and rolls back when shoes
//! refused it. It never reports success that shoes didn't confirm.

use std::fmt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{Context, anyhow};
use nix::sys::signal::{Signal, killpg};
use nix::unistd::Pid;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::{Semaphore, broadcast, mpsc, oneshot};
use tokio::task::AbortHandle;
use tokio::time::Instant;

use super::render::{
    CustomInfo, HEADER, MARKER, map_shoes_error, redact_main_yaml, render, rendered_hash,
    validate_custom,
};
use super::store::{self, NewRevision};
use super::{
    ApplyOutcome, ApplyResult, CheckResult, ConfigStatus, ConfigView, ImpactKind, Outcome, Problem,
    ProblemSource, SCHEMA_VERSION,
};
use crate::db::Db;
use crate::supervisor::{OutputEvent, ShoesState, Supervisor, SupervisorEvent};

const PANEL_FILE: &str = "panel.shoes.yaml";
const PREV_FILE: &str = "panel.shoes.yaml.prev";
const MAIN_FILE: &str = "main.yaml";
const CANDIDATE_PREFIX: &str = ".panel.shoes.yaml.candidate-";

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
}

impl PipelineTiming {
    pub fn production(batch_window: Duration) -> Self {
        Self {
            check_timeout: Duration::from_secs(15),
            confirm_timeout: Duration::from_secs(30),
            batch_window,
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
    /// The window is a debounce: each new batched request restarts it, and
    /// only the last request runs; the others get its result. So only the
    /// last request's `expected_live` is checked. Batched callers apply a
    /// desired state rather than an edit of one revision, so they don't
    /// guard against stale edits: they pass the live revision as they read
    /// it (`None` while there is none), not a revision a user edited.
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

/// What `status()` needs without touching the database.
#[derive(Default)]
struct Cached {
    disk_hash: Option<String>,
    live: Option<(i64, Outcome)>,
}

struct Inner {
    deps: PipelineDeps,
    timing: PipelineTiming,
    cached: Mutex<Cached>,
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
            check_permit: Semaphore::new(1),
            check_current: Mutex::new(None),
        });
        inner.reconcile().await?;
        let (tx, rx) = mpsc::unbounded_channel();
        tokio::spawn(worker(inner.clone(), rx));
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
        let disk = read_or_empty(&inner.path(PANEL_FILE)).await?;
        let drift = store::disk_hash(&inner.deps.db)
            .await?
            .is_some_and(|h| h != rendered_hash(&disk));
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
    pub fn status(&self) -> ConfigStatus {
        let (disk_hash, live) = {
            let c = lock(&self.inner.cached);
            (c.disk_hash.clone(), c.live)
        };
        let drift = disk_hash.is_some_and(|h| {
            let disk = match std::fs::read_to_string(self.inner.path(PANEL_FILE)) {
                Ok(t) => t,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
                Err(_) => return true,
            };
            rendered_hash(&disk) != h
        });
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

/// Creates (or truncates) `path` readable by the owner only: the panel file
/// can hold credentials.
async fn private_file(path: &Path) -> std::io::Result<tokio::fs::File> {
    tokio::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)
        .await
}

async fn read_or_empty(path: &Path) -> anyhow::Result<String> {
    match tokio::fs::read_to_string(path).await {
        Ok(t) => Ok(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e).with_context(|| format!("reading {}", path.display())),
    }
}

/// Formats a timeout for messages: "2 s", or "500 ms" below whole seconds.
fn human(d: Duration) -> String {
    if d.subsec_nanos() == 0 {
        format!("{} s", d.as_secs())
    } else {
        format!("{} ms", d.as_millis())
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
        // Batched: collect until the window passes quietly. A `Now` request
        // ends the window early and runs after the batch, in arrival order.
        let mut batch = vec![job];
        loop {
            match tokio::time::timeout(inner.timing.batch_window, rx.recv()).await {
                Ok(Some(next)) if next.work.urgency() == Urgency::Batched => batch.push(next),
                Ok(Some(next)) => {
                    carried = Some(next);
                    break;
                }
                Ok(None) | Err(_) => break,
            }
        }
        let Some(last) = batch.pop() else { continue };
        let result = inner.handle(last.work).await;
        for job in batch {
            let _ = job.reply.send(dup(&result));
        }
        let _ = last.reply.send(result);
    }
}

/// What shoes said after the trigger.
enum Confirm {
    Ready,
    Rejected(String),
    /// The reload failed and shoes exited, or a (re)started shoes died.
    Died(String),
    SpawnFailed(String),
    Silent,
}

/// Kills a `shoes check` process group if the check is dropped mid-run.
struct GroupKill(Option<Pid>);

impl GroupKill {
    fn kill(&mut self) {
        if let Some(pgid) = self.0.take() {
            let _ = killpg(pgid, Signal::SIGKILL);
        }
    }
}

impl Drop for GroupKill {
    fn drop(&mut self) {
        self.kill();
    }
}

/// A candidate file, removed when dropped unless it was renamed into place.
struct Candidate(PathBuf);

impl Drop for Candidate {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

async fn read_all(pipe: Option<impl AsyncRead + Unpin>) -> Vec<u8> {
    let mut buf = Vec::new();
    if let Some(mut pipe) = pipe {
        let _ = pipe.read_to_end(&mut buf).await;
    }
    buf
}

impl Inner {
    fn path(&self, name: &str) -> PathBuf {
        self.deps.config_dir.join(name)
    }

    /// Startup: brings the stored state in line with the disk before the
    /// worker takes requests.
    async fn reconcile(&self) -> anyhow::Result<()> {
        let db = &self.deps.db;
        self.remove_stale_candidates().await?;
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
        self.refresh_cache().await
    }

    /// Removes candidates a run left behind when the hub stopped mid-check.
    async fn remove_stale_candidates(&self) -> anyhow::Result<()> {
        let dir = &self.deps.config_dir;
        let mut entries = tokio::fs::read_dir(dir)
            .await
            .with_context(|| format!("reading {}", dir.display()))?;
        while let Some(entry) = entries.next_entry().await? {
            if entry
                .file_name()
                .to_string_lossy()
                .starts_with(CANDIDATE_PREFIX)
            {
                let _ = tokio::fs::remove_file(entry.path()).await;
            }
        }
        Ok(())
    }

    async fn handle(&self, work: Work) -> Reply {
        match work {
            Work::Apply(req) => self.run(req, RunMode::Normal).await,
            Work::Resolve { how, actor } => self.resolve(how, &actor).await,
        }
    }

    async fn resolve(&self, how: DriftResolution, actor: &str) -> Reply {
        let db = &self.deps.db;
        let disk = read_or_empty(&self.path(PANEL_FILE)).await?;
        if store::disk_hash(db).await? == Some(rendered_hash(&disk)) {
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

    async fn refresh_cache(&self) -> anyhow::Result<()> {
        let disk_hash = store::disk_hash(&self.deps.db).await?;
        let live = store::live_revision(&self.deps.db)
            .await?
            .map(|r| (r.summary.id, r.summary.outcome));
        *lock(&self.cached) = Cached { disk_hash, live };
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
        let suffix = hex::encode(crate::accounts::random_bytes(4));
        let candidate = Candidate(self.path(&format!("{CANDIDATE_PREFIX}{suffix}")));
        {
            let mut f = private_file(&candidate.0)
                .await
                .with_context(|| format!("writing {}", candidate.0.display()))?;
            f.write_all(rendered.as_bytes()).await?;
            f.sync_all().await?;
        }
        let shoes_problem = |message: String| Problem {
            source: ProblemSource::Shoes,
            line: None,
            entry: None,
            message,
        };
        let mut child = match Command::new(&self.deps.shoes_bin)
            .arg("check")
            .arg(self.path(MAIN_FILE))
            .arg(&candidate.0)
            .current_dir(&self.deps.config_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .process_group(0)
            .spawn()
        {
            Ok(child) => child,
            Err(e) => {
                let bin = self.deps.shoes_bin.display();
                return Ok(Err(shoes_problem(format!(
                    "could not run {bin} check: {e}"
                ))));
            }
        };
        // Its own process group, so a timeout or a cancelled check also takes
        // down anything it started.
        let mut group = GroupKill(child.id().map(|pid| Pid::from_raw(pid as i32)));
        let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
        let finished = tokio::time::timeout(self.timing.check_timeout, async {
            tokio::join!(child.wait(), read_all(stdout), read_all(stderr))
        })
        .await;
        let Ok((status, stdout, stderr)) = finished else {
            group.kill();
            // The check itself too, should the group kill have failed.
            let _ = child.start_kill();
            let _ = child.wait().await;
            let timeout = human(self.timing.check_timeout);
            return Ok(Err(shoes_problem(format!(
                "shoes check timed out after {timeout}"
            ))));
        };
        group.0 = None;
        let status = status.context("waiting for shoes check")?;
        if status.success() {
            return Ok(Ok(candidate));
        }
        let mut text = String::from_utf8_lossy(&stderr).into_owned();
        if text.trim().is_empty() {
            text = String::from_utf8_lossy(&stdout).into_owned();
        }
        if text.trim().is_empty() {
            text = format!("shoes check failed ({status})");
        }
        let path = candidate.0.to_string_lossy();
        Ok(Err(map_shoes_error(&text, &path, 0, info)))
    }

    /// One apply run. Every check that can refuse the request happens here,
    /// in the worker, so it sees the state left by the previous run.
    async fn run(&self, req: ApplyRequest, mode: RunMode) -> Reply {
        let db = &self.deps.db;
        let disk = read_or_empty(&self.path(PANEL_FILE)).await?;
        let disk_hash = rendered_hash(&disk);
        let stored_hash = store::disk_hash(db).await?;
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
        let running = match (&live, drifted) {
            (Some(r), true) => r.rendered_yaml.clone(),
            _ => disk.clone(),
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
        let attempted = self.attempt(&disk, &running, &rendered, &info).await;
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
        store::set_disk_hash(&self.deps.db, stored).await?;
        self.refresh_cache().await
    }

    /// Records the hash of whatever file is on disk now, prunes old
    /// revisions and refreshes the cached status.
    async fn finish(&self) -> anyhow::Result<()> {
        let disk = read_or_empty(&self.path(PANEL_FILE)).await?;
        store::set_disk_hash(&self.deps.db, &rendered_hash(&disk)).await?;
        store::prune(&self.deps.db, store::KEEP_REVISIONS).await?;
        self.refresh_cache().await
    }

    /// Records the hash of the file about to be on disk, before the rename
    /// that puts it there, so `status()` doesn't report our own swap as drift.
    async fn expect_disk(&self, hash: &str) -> anyhow::Result<()> {
        store::set_disk_hash(&self.deps.db, hash).await?;
        lock(&self.cached).disk_hash = Some(hash.to_owned());
        Ok(())
    }

    /// Check, swap, trigger, confirm, roll back. `old` is the file on disk,
    /// `running` what shoes runs (they differ over a hand edit). Returns the
    /// outcome, the problems (for `check_failed`) and shoes' message.
    async fn attempt(
        &self,
        old: &str,
        running: &str,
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
        let restart = super::impact::impact(running, rendered, &main).kind == ImpactKind::Restart
            || sup.status().state != ShoesState::Ready;
        let (old_hash, new_hash) = (rendered_hash(old), rendered_hash(rendered));
        let had_prev = self.swap(&candidate.0, &new_hash, &old_hash).await?;

        // Subscribe before triggering, so no answer is missed.
        let mut rx = sup.subscribe();
        let confirm = if !restart && sup.reload().is_ok() {
            self.await_reload(&mut rx).await?
        } else {
            sup.restart_now();
            self.await_restart(&mut rx).await?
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
                let over_drift = old != running;
                if over_drift {
                    self.write_panel(running).await?;
                } else {
                    self.restore(had_prev, &old_hash).await?;
                }
                let mut rx = sup.subscribe();
                sup.restart_now();
                let after = match self.await_restart(&mut rx).await? {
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
                    "the live revision"
                } else {
                    "the previous file"
                };
                let msg = format!("{msg}; restarted on {previous}: {after}");
                (Outcome::FailedRestored, Vec::new(), Some(msg))
            }
        })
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

    /// Waits for shoes' answer to a SIGHUP.
    ///
    /// shoes' answer carries no id, so a late `Servers ready` from an earlier
    /// reload that went unconfirmed (it took longer than the confirm timeout)
    /// can be taken as this reload's confirmation. That is accepted: the
    /// earlier run was already recorded as unconfirmed, shoes reloads from
    /// the file and so reaches this file in the end, and a reload slower than
    /// the 30 s timeout is not something shoes does in practice.
    async fn await_reload(
        &self,
        rx: &mut broadcast::Receiver<SupervisorEvent>,
    ) -> anyhow::Result<Confirm> {
        let deadline = Instant::now() + self.timing.confirm_timeout;
        loop {
            let Some(event) = next_event(rx, deadline).await? else {
                return Ok(Confirm::Silent);
            };
            match event {
                SupervisorEvent::Output(OutputEvent::Ready) => return Ok(Confirm::Ready),
                SupervisorEvent::Output(OutputEvent::RejectedRetained(m)) => {
                    return Ok(Confirm::Rejected(format!(
                        "Reload rejected; current servers retained: {m}"
                    )));
                }
                SupervisorEvent::Output(OutputEvent::RejectedRestored(m)) => {
                    return Ok(Confirm::Rejected(format!(
                        "Reload rejected; previous servers restored: {m}"
                    )));
                }
                // shoes exits right after this line; restore and restart at
                // once rather than wait for the exit.
                SupervisorEvent::Output(OutputEvent::ActivationFailed(m)) => {
                    return Ok(Confirm::Died(format!("Reload activation failed: {m}")));
                }
                SupervisorEvent::Exited { code } => {
                    return Ok(Confirm::Died(self.exit_message(code)));
                }
                SupervisorEvent::SpawnFailed { error } => return Ok(Confirm::SpawnFailed(error)),
                SupervisorEvent::Output(OutputEvent::Other) | SupervisorEvent::Spawned { .. } => {}
            }
        }
    }

    /// Waits for a child started by `restart_now` to report ready or die.
    /// Events before its `Spawned` belong to the child being replaced.
    async fn await_restart(
        &self,
        rx: &mut broadcast::Receiver<SupervisorEvent>,
    ) -> anyhow::Result<Confirm> {
        let deadline = Instant::now() + self.timing.confirm_timeout;
        let mut spawned = false;
        loop {
            let Some(event) = next_event(rx, deadline).await? else {
                return Ok(Confirm::Silent);
            };
            match event {
                SupervisorEvent::SpawnFailed { error } => return Ok(Confirm::SpawnFailed(error)),
                SupervisorEvent::Spawned { .. } => spawned = true,
                SupervisorEvent::Output(OutputEvent::Ready) if spawned => {
                    return Ok(Confirm::Ready);
                }
                SupervisorEvent::Exited { code } if spawned => {
                    return Ok(Confirm::Died(self.exit_message(code)));
                }
                _ => {}
            }
        }
    }

    fn exit_message(&self, code: Option<i32>) -> String {
        let status = self.deps.supervisor.status();
        let how = match code {
            Some(code) => format!("shoes exited with code {code}"),
            None => "shoes was killed by a signal".to_string(),
        };
        match status.last_error {
            Some(err) => format!("{how}: {err}"),
            None => how,
        }
    }
}

/// The next supervisor event before `deadline`, or `None` at the deadline.
/// Lag only means missed events, so reading goes on.
async fn next_event(
    rx: &mut broadcast::Receiver<SupervisorEvent>,
    deadline: Instant,
) -> anyhow::Result<Option<SupervisorEvent>> {
    loop {
        match tokio::time::timeout_at(deadline, rx.recv()).await {
            Err(_) => return Ok(None),
            Ok(Ok(event)) => return Ok(Some(event)),
            Ok(Err(broadcast::error::RecvError::Lagged(_))) => continue,
            Ok(Err(broadcast::error::RecvError::Closed)) => {
                return Err(anyhow!("the supervisor's event stream closed"));
            }
        }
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
