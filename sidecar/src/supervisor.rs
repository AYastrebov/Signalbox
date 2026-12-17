//! Runs stock shoes as a child process, tracks its state from its output and
//! restarts it with backoff.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::io::Write;
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use nix::sys::signal::{Signal, kill, killpg};
use nix::unistd::Pid;
use serde::Serialize;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Command;
use tokio::sync::{Notify, broadcast, watch};
use tokio::time::Instant;

use crate::log_level::{LogLevel, rust_log};
use crate::shoes_output::{LastExit, LastWords, RecentLine, Ring, Stops};

const EVENT_CAPACITY: usize = 64;
/// The longest output line kept; the rest of a longer line is dropped.
pub const MAX_LINE: usize = 64 * 1024;
/// Appended to a line cut at [`MAX_LINE`].
const TRUNCATED: &str = " [truncated]";
/// How long the pipes are still read after the child exited. Whatever it
/// started that still holds them is then killed and reading stops.
const DRAIN_AFTER_EXIT: Duration = Duration::from_secs(2);

/// Kills a process group (SIGKILL) when dropped, unless disarmed. Children
/// run as group leaders (`process_group(0)`), so the group id is their pid.
pub(crate) struct GroupKill(Option<Pid>);

impl GroupKill {
    pub(crate) fn new(pid: Option<u32>) -> Self {
        Self(pid.map(|p| Pid::from_raw(p as i32)))
    }

    /// Signals the whole group, while armed.
    pub(crate) fn signal(&self, signal: Signal) {
        if let Some(pgid) = self.0 {
            let _ = killpg(pgid, signal);
        }
    }

    /// SIGKILLs the group and disarms.
    pub(crate) fn kill(&mut self) {
        self.signal(Signal::SIGKILL);
        self.0 = None;
    }

    /// Forgets the group: once its leader is reaped, its id may be reused.
    pub(crate) fn disarm(&mut self) {
        self.0 = None;
    }
}

impl Drop for GroupKill {
    fn drop(&mut self) {
        self.kill();
    }
}

/// What a shoes output line means. Milestone 2's reload pipeline consumes this.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OutputEvent {
    Ready,
    RejectedRetained(String),
    RejectedRestored(String),
    ActivationFailed(String),
    /// A certificate source couldn't be renewed, or its files read again
    /// (spec 36). shoes goes on with the last good certificate.
    RenewalFailed {
        source: String,
        reason: String,
        /// Seconds until shoes tries again, for ACME.
        retry_in: Option<i64>,
    },
    Other,
}

/// The last failure of one certificate source.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FailedRenewal {
    /// When the line came in, in Unix seconds: shoes writes local time
    /// without an offset.
    pub at: i64,
    pub reason: String,
    pub retry_in: Option<i64>,
}

/// The most kept of a reason.
const MAX_REASON: usize = 500;
/// The most sources whose failures are kept.
const MAX_SOURCES: usize = 256;

pub fn parse_line(line: &str) -> OutputEvent {
    if line.trim_end() == "Servers ready" {
        return OutputEvent::Ready;
    }
    if let Some(rest) = line.strip_prefix("Reload rejected; current servers retained:") {
        return OutputEvent::RejectedRetained(rest.trim().to_string());
    }
    if let Some(rest) = line.strip_prefix("Reload rejected; previous servers restored:") {
        return OutputEvent::RejectedRestored(rest.trim().to_string());
    }
    if let Some(rest) = line.strip_prefix("shoes: Reload activation failed:") {
        return OutputEvent::ActivationFailed(rest.trim().to_string());
    }
    renewal_failed(line).unwrap_or(OutputEvent::Other)
}

/// The two lines shoes logs about a certificate source that failed
/// (certificates/acme.rs and certificates/runtime.rs). Only from that module,
/// and only whole: part of another line isn't one.
fn renewal_failed(line: &str) -> Option<OutputEvent> {
    let (prefix, message) = line.strip_prefix('[')?.split_once("] ")?;
    let (_, module) = prefix.rsplit_once(' ')?;
    if !module.starts_with("shoes::certificates") {
        return None;
    }
    let (source, what) = message
        .strip_prefix("Certificate source ")?
        .split_once(' ')?;
    let (reason, retry_in) =
        if let Some(acme) = what.strip_prefix("ACME attempt failed (state_dir '") {
            let (_, acme) = acme.split_once("'): ")?;
            let (reason, rest) = acme.rsplit_once("; retry in ")?;
            let seconds = rest.strip_suffix(" seconds; retaining last good certificate")?;
            (reason, Some(seconds.parse().ok()?))
        } else {
            let reason = what.strip_prefix("update failed: ")?.strip_suffix(
                "; retrying and retaining last good pair (expired certificates are not served)",
            )?;
            (reason, None)
        };
    Some(OutputEvent::RenewalFailed {
        source: source.to_string(),
        reason: reason.chars().take(MAX_REASON).collect(),
        retry_in,
    })
}

/// What subscribers of [`Supervisor::subscribe`] see: every spawn (or failed
/// spawn), every recognized output line (never [`OutputEvent::Other`]) and
/// every child exit, shutdown included.
///
/// Each event is sent only after [`Supervisor::status`] reflects it, so a
/// subscriber may read the status right after receiving one.
///
/// After [`Supervisor::restart_now`], ignore everything before the first
/// `Spawned` of a pid other than the one the call returned: until then the
/// events (an `Exited` of the old child, say) belong to the run being
/// replaced. (A subscriber can see that old child's own `Spawned` when it
/// was respawned from backoff just before the call.) An `Exited` after the
/// new child's `Spawned` means the new child died.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SupervisorEvent {
    /// A new child started; its pid is already in the status.
    Spawned {
        pid: u32,
    },
    /// Starting the child failed (missing binary, say). The run loop backs
    /// off and retries as after a crash.
    SpawnFailed {
        error: String,
    },
    Output(OutputEvent),
    /// The child's exit code, or `None` when a signal killed it.
    Exited {
        code: Option<i32>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, utoipa::ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum ShoesState {
    Starting,
    Ready,
    Exited,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct ShoesStatus {
    pub state: ShoesState,
    #[schema(required = true)]
    pub pid: Option<u32>,
    pub restarts: u32,
    #[schema(required = true)]
    pub version: Option<String>,
    #[schema(required = true)]
    pub last_error: Option<String>,
    /// The last time shoes stopped by itself, kept until the hub restarts.
    #[schema(required = true)]
    pub last_exit: Option<LastExit>,
}

/// Restart delay after `attempt` consecutive failed runs: 1, 2, 5, 10, 30, 30...
pub fn backoff_for(attempt: u32) -> Duration {
    const LADDER: [u64; 5] = [1, 2, 5, 10, 30];
    Duration::from_secs(LADDER[(attempt as usize).min(LADDER.len() - 1)])
}

/// Time scales, adjustable so tests need not sleep for real seconds.
#[derive(Debug, Clone, Copy)]
pub struct SupervisorTiming {
    /// How long one backoff "second" lasts.
    pub unit: Duration,
    /// Uptime after which the consecutive-failure count resets.
    pub reset_after: Duration,
    /// How long a SIGTERMed child gets before SIGKILL.
    pub term_grace: Duration,
    /// How long `shoes -V` may take before it's killed and the version
    /// left unknown.
    pub version_timeout: Duration,
}

impl SupervisorTiming {
    pub const fn production() -> Self {
        Self {
            unit: Duration::from_secs(1),
            reset_after: Duration::from_secs(60),
            term_grace: Duration::from_secs(10),
            version_timeout: Duration::from_secs(5),
        }
    }

    /// One backoff second lasts `unit`; the reset window stays 60 units and
    /// the TERM grace 10. The version probe keeps its 5 s: it runs a real
    /// process, which a slow runner shouldn't make miss.
    pub fn scaled(unit: Duration) -> Self {
        Self {
            unit,
            reset_after: unit * 60,
            term_grace: unit * 10,
            version_timeout: Duration::from_secs(5),
        }
    }

    fn delay(&self, attempt: u32) -> Duration {
        self.unit * backoff_for(attempt).as_secs() as u32
    }
}

struct Shared {
    status: Mutex<ShoesStatus>,
    lines: Mutex<Ring>,
    /// The last words of the current run. shoes logs everything (INFO
    /// included) to stderr, so this only becomes `last_error` on exit.
    last_words: Mutex<LastWords>,
    stops: Mutex<Stops>,
    /// What the next child gets as `RUST_LOG`; `None`: what the hub has.
    log_level: Mutex<Option<LogLevel>>,
    /// See [`Supervisor::failed_renewals`].
    failed_renewals: Mutex<BTreeMap<String, FailedRenewal>>,
    stop: watch::Sender<bool>,
    done: watch::Sender<bool>,
    events: broadcast::Sender<SupervisorEvent>,
    /// Wakes the run loop out of a backoff sleep (see `restart_now`).
    kick: Notify,
    /// Set by `restart_now`: respawn after the next exit without backoff and
    /// without counting it as a failed run.
    skip_backoff: AtomicBool,
    /// Open apply windows (see [`Supervisor::apply_window`]). While none is
    /// open, a reload's answer is one no apply asked for.
    apply_windows: AtomicUsize,
    /// The pid `restart_now` stopped (0: none), so its exit isn't taken for
    /// a failure. Cleared when the next child is recorded.
    restart_pid: AtomicU32,
}

impl Shared {
    fn new() -> Self {
        Shared {
            status: Mutex::new(ShoesStatus {
                state: ShoesState::Starting,
                pid: None,
                restarts: 0,
                version: None,
                last_error: None,
                last_exit: None,
            }),
            lines: Mutex::default(),
            last_words: Mutex::default(),
            stops: Mutex::default(),
            log_level: Mutex::new(None),
            failed_renewals: Mutex::default(),
            stop: watch::channel(false).0,
            done: watch::channel(false).0,
            events: broadcast::channel(EVENT_CAPACITY).0,
            kick: Notify::new(),
            skip_backoff: AtomicBool::new(false),
            apply_windows: AtomicUsize::new(0),
            restart_pid: AtomicU32::new(0),
        }
    }

    fn emit(&self, event: SupervisorEvent) {
        // No subscribers is fine.
        let _ = self.events.send(event);
    }
}

/// An apply's window, from its signal (SIGHUP or restart) to the end of its
/// confirm, a late answer's wait included. While one is open, shoes' reload
/// answers are taken as today: they set the status and reach subscribers.
/// Dropping the last one closes the window.
pub struct ApplyWindow {
    shared: Arc<Shared>,
}

impl Drop for ApplyWindow {
    fn drop(&mut self) {
        self.shared.apply_windows.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Stops the run loop, and with it the child, when the last [`Supervisor`]
/// handle goes away.
struct StopOnDrop(Arc<Shared>);

impl Drop for StopOnDrop {
    fn drop(&mut self) {
        self.0.stop.send_replace(true);
    }
}

/// A handle on the supervised shoes; clones share it.
///
/// Dropping the last clone stops the run loop as [`Supervisor::shutdown`]
/// would (SIGTERM to the child's process group, SIGKILL after the grace),
/// without waiting for it. The loop needs the runtime to finish: if the
/// runtime goes down first, the child is SIGKILLed with its group as the
/// loop is dropped. Call `shutdown` to wait for a clean stop. Tasks holding
/// a clone (the apply pipeline's worker) keep the loop alive.
#[derive(Clone)]
pub struct Supervisor {
    shared: Arc<Shared>,
    timing: SupervisorTiming,
    _stop_on_drop: Arc<StopOnDrop>,
}

impl Supervisor {
    /// Runs `bin args` in `cwd`. The hub passes its config dir, where
    /// `shoes check` also runs, so a relative path in the config (a PEM
    /// `path`, `cache_file_path`) means the same file to both.
    /// `log_level` is the one chosen in the panel, if any.
    pub fn start(
        bin: PathBuf,
        args: Vec<OsString>,
        cwd: PathBuf,
        log_level: Option<LogLevel>,
    ) -> Supervisor {
        Self::start_as(bin, args, cwd, log_level, SupervisorTiming::production())
    }

    pub fn start_with_timing(
        bin: PathBuf,
        args: Vec<OsString>,
        cwd: PathBuf,
        timing: SupervisorTiming,
    ) -> Supervisor {
        Self::start_as(bin, args, cwd, None, timing)
    }

    fn start_as(
        bin: PathBuf,
        args: Vec<OsString>,
        cwd: PathBuf,
        log_level: Option<LogLevel>,
        timing: SupervisorTiming,
    ) -> Supervisor {
        let shared = Arc::new(Shared::new());
        *shared.log_level.lock().unwrap() = log_level;
        tokio::spawn(run_loop(shared.clone(), bin, args, cwd, timing));
        Supervisor {
            _stop_on_drop: Arc::new(StopOnDrop(shared.clone())),
            shared,
            timing,
        }
    }

    pub fn status(&self) -> ShoesStatus {
        let status = self.shared.status.lock().unwrap().clone();
        let stops = self.shared.stops.lock().unwrap();
        ShoesStatus {
            last_exit: stops.last(crate::accounts::now_secs()),
            ..status
        }
    }

    /// The level every child from now on starts with. The running one isn't
    /// told (see `log_level.rs`).
    pub fn set_log_level(&self, level: LogLevel) {
        *self.shared.log_level.lock().unwrap() = Some(level);
    }

    pub fn log_level(&self) -> Option<LogLevel> {
        *self.shared.log_level.lock().unwrap()
    }

    pub fn recent_lines(&self) -> Vec<String> {
        self.shared.lines.lock().unwrap().raw()
    }

    /// The same lines, read, with their times and where shoes started.
    pub fn recent(&self) -> Vec<RecentLine> {
        self.shared.lines.lock().unwrap().recent()
    }

    /// The last failure shoes logged for each certificate source, by name.
    /// shoes doesn't say when one is over.
    pub fn failed_renewals(&self) -> BTreeMap<String, FailedRenewal> {
        self.shared.failed_renewals.lock().unwrap().clone()
    }

    /// A fresh receiver of output events and exits from now on.
    pub fn subscribe(&self) -> broadcast::Receiver<SupervisorEvent> {
        self.shared.events.subscribe()
    }

    /// Opens an apply window; take it before signalling shoes and keep it
    /// until the answer is read. Outside every window, a `Servers ready`
    /// from a running shoes or a `Reload rejected; …` is a reload no apply
    /// asked for (shoes 0.3.7 reloads on its own when a remote rule source
    /// refreshes): it's logged and otherwise ignored, so it neither touches
    /// `last_error` nor reaches subscribers as an answer.
    pub fn apply_window(&self) -> ApplyWindow {
        self.shared.apply_windows.fetch_add(1, Ordering::SeqCst);
        ApplyWindow {
            shared: self.shared.clone(),
        }
    }

    /// Asks the running shoes to reload its config (SIGHUP). The outcome
    /// arrives on the event stream.
    pub fn reload(&self) -> anyhow::Result<()> {
        let pid = self
            .status()
            .pid
            .ok_or_else(|| anyhow::anyhow!("shoes is not running"))?;
        kill(Pid::from_raw(pid as i32), Signal::SIGHUP)
            .map_err(|err| anyhow::anyhow!("signalling shoes: {err}"))
    }

    /// Restarts shoes at once: SIGTERMs a running child's process group
    /// (SIGKILL after the TERM grace, should it ignore that), or cuts a
    /// pending backoff short. The exit doesn't set `last_error`.
    /// The respawn skips backoff and doesn't count as a failed run. Does
    /// nothing once shutdown started. Returns without waiting for the child,
    /// and with the pid of the child it signalled (`None` when none was
    /// running), whose events a caller then knows aren't the new child's.
    pub fn restart_now(&self) -> Option<u32> {
        if *self.shared.stop.borrow() {
            return None;
        }
        let signalled = {
            // Under the status lock, against run_once recording a new pid:
            // either this sees the pid and stops that child, or the child
            // starts after this call and recording its pid clears the flag.
            let status = self.shared.status.lock().unwrap();
            // Flag first, so the run loop sees it whichever way it gets woken.
            self.shared.skip_backoff.store(true, Ordering::SeqCst);
            if let Some(pid) = status.pid {
                self.shared.restart_pid.store(pid, Ordering::SeqCst);
                let _ = killpg(Pid::from_raw(pid as i32), Signal::SIGTERM);
                tokio::spawn(kill_after_grace(
                    self.shared.clone(),
                    pid,
                    self.timing.term_grace,
                ));
            }
            status.pid
        };
        self.shared.kick.notify_waiters();
        signalled
    }

    /// Stops the restart loop and the child (SIGTERM to its process group,
    /// then SIGKILL after the TERM grace, 10 s in production), reading its
    /// output meanwhile. The exit doesn't set `last_error`.
    pub fn shutdown(&self) -> impl Future<Output = ()> + use<> {
        let shared = self.shared.clone();
        async move {
            shared.stop.send_replace(true);
            let mut done = shared.done.subscribe();
            let _ = done.wait_for(|d| *d).await;
        }
    }
}

/// SIGKILLs `pid`'s process group after `grace` if it still is the
/// supervised child.
async fn kill_after_grace(shared: Arc<Shared>, pid: u32, grace: Duration) {
    tokio::time::sleep(grace).await;
    // Under the status lock, against the run loop recording a new child. A
    // pid still recorded is that child, or one reaped moments ago whose
    // pipes are still draining (its pid is not reused that fast in practice).
    // Its replacement, if any, has a new pid.
    let status = shared.status.lock().unwrap();
    if status.pid == Some(pid) {
        let _ = killpg(Pid::from_raw(pid as i32), Signal::SIGKILL);
    }
}

/// Resolves once shutdown was requested. (Returns `()` so no watch guard is
/// held across other awaits, which would make the futures non-Send.)
async fn stopped(rx: &mut watch::Receiver<bool>) {
    let _ = rx.wait_for(|s| *s).await;
}

/// Line reader tolerant of invalid UTF-8 (decoded lossily). Only EOF, or a
/// second consecutive read error, ends the stream. A line longer than
/// [`MAX_LINE`] is cut there, marked, and the rest of it skipped.
struct LineReader<R> {
    reader: R,
    buf: Vec<u8>,
    truncated: bool,
    last_failed: bool,
}

impl<R: AsyncRead + Unpin> LineReader<BufReader<R>> {
    fn new(reader: R) -> Self {
        Self::from_buffered(BufReader::new(reader))
    }
}

impl<R: AsyncBufRead + Unpin> LineReader<R> {
    fn from_buffered(reader: R) -> Self {
        Self {
            reader,
            buf: Vec::new(),
            truncated: false,
            last_failed: false,
        }
    }

    /// The line read so far, without its `\n` and then one `\r`.
    fn take_line(&mut self) -> String {
        if !self.truncated && self.buf.last() == Some(&b'\r') {
            self.buf.pop();
        }
        let mut line = String::from_utf8_lossy(&self.buf).into_owned();
        if self.truncated {
            line.push_str(TRUNCATED);
        }
        self.buf.clear();
        self.truncated = false;
        line
    }

    /// Cancel-safe: partial data stays in `buf` until a full line is read.
    async fn next(&mut self) -> Option<String> {
        loop {
            let chunk = match self.reader.fill_buf().await {
                Ok(chunk) => chunk,
                Err(_) if self.last_failed => return None,
                Err(_) => {
                    self.last_failed = true;
                    continue;
                }
            };
            self.last_failed = false;
            if chunk.is_empty() {
                // EOF: a last line without its newline still counts.
                if self.buf.is_empty() && !self.truncated {
                    return None;
                }
                return Some(self.take_line());
            }
            let newline = chunk.iter().position(|b| *b == b'\n');
            let (part, used) = match newline {
                Some(i) => (&chunk[..i], i + 1),
                None => (chunk, chunk.len()),
            };
            let room = MAX_LINE - self.buf.len();
            if part.len() > room {
                self.buf.extend_from_slice(&part[..room]);
                self.truncated = true;
            } else if !self.truncated {
                self.buf.extend_from_slice(part);
            }
            self.reader.consume(used);
            if newline.is_some() {
                return Some(self.take_line());
            }
        }
    }
}

fn handle_line(shared: &Shared, line: &str, is_stderr: bool) {
    // Pass shoes' output through so it shows up in the container/service log.
    if is_stderr {
        handle_line_to(shared, line, true, &mut std::io::stderr().lock());
    } else {
        handle_line_to(shared, line, false, &mut std::io::stdout().lock());
    }
}

fn handle_line_to(shared: &Shared, line: &str, is_stderr: bool, out: &mut dyn Write) {
    // Never panic here: println! would on EPIPE (SIGPIPE is ignored in Rust),
    // unwinding run_once and leaving shoes dead with no restart.
    let _ = writeln!(out, "{line}");
    let now = crate::accounts::now_millis();
    shared.lines.lock().unwrap().line(now, line);
    let event = parse_line(line);
    if let Some(note) = unprompted(shared, &event) {
        let _ = writeln!(out, "{note}");
        return;
    }
    update_status(shared, line, &event, is_stderr);
    note_renewal(shared, &event);
    // After the status update (lock released), so subscribers never read a
    // status older than the event.
    if event != OutputEvent::Other {
        shared.emit(SupervisorEvent::Output(event));
    }
}

fn note_renewal(shared: &Shared, event: &OutputEvent) {
    let OutputEvent::RenewalFailed {
        source,
        reason,
        retry_in,
    } = event
    else {
        return;
    };
    let mut failed = shared.failed_renewals.lock().unwrap();
    if failed.len() >= MAX_SOURCES && !failed.contains_key(source) {
        let oldest = failed.iter().min_by_key(|(_, f)| f.at);
        if let Some(name) = oldest.map(|(name, _)| name.clone()) {
            failed.remove(&name);
        }
    }
    failed.insert(
        source.clone(),
        FailedRenewal {
            at: crate::accounts::now_secs(),
            reason: reason.clone(),
            retry_in: *retry_in,
        },
    );
}

/// The log note for a reload answer no apply asked for, or `None` when the
/// line is to be taken as today. A `Servers ready` while starting is the
/// child's startup, never a reload's.
fn unprompted(shared: &Shared, event: &OutputEvent) -> Option<String> {
    if shared.apply_windows.load(Ordering::SeqCst) > 0 {
        return None;
    }
    match event {
        OutputEvent::Ready if shared.status.lock().unwrap().state != ShoesState::Starting => {
            Some("shoes-admin: info: shoes reloaded with no apply in flight; ignored".to_string())
        }
        OutputEvent::RejectedRetained(m) | OutputEvent::RejectedRestored(m) => Some(format!(
            "shoes-admin: warn: shoes rejected a reload no apply asked for; ignored: {m}"
        )),
        _ => None,
    }
}

fn update_status(shared: &Shared, line: &str, event: &OutputEvent, is_stderr: bool) {
    let mut status = shared.status.lock().unwrap();
    match event {
        OutputEvent::Ready => {
            if status.state == ShoesState::Starting {
                status.state = ShoesState::Ready;
            }
            status.last_error = None;
        }
        OutputEvent::RejectedRetained(_) | OutputEvent::RejectedRestored(_) => {
            status.last_error = Some(line.to_string())
        }
        OutputEvent::ActivationFailed(_) => {
            status.last_error = Some(line.to_string());
            // shoes exits after this one.
            shared.last_words.lock().unwrap().note(line);
        }
        OutputEvent::RenewalFailed { .. } | OutputEvent::Other => {
            if is_stderr {
                shared.last_words.lock().unwrap().note(line);
            }
        }
    }
}

/// `bin -V`'s one line, or `None` when it fails or takes over `timeout`
/// (then it's killed with anything it started).
async fn read_version(bin: &PathBuf, timeout: Duration) -> Option<String> {
    let child = Command::new(bin)
        // One line, `shoes 0.3.7`; `--version` prints three since 0.3.7.
        .arg("-V")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .process_group(0)
        .spawn()
        .ok()?;
    let mut group = GroupKill::new(child.id());
    let out = tokio::time::timeout(timeout, child.wait_with_output()).await;
    let Ok(Ok(out)) = out else {
        // Timed out (or failed): the group goes with `group`.
        return None;
    };
    // Reaped: its group id may be reused from now on.
    group.disarm();
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!text.is_empty()).then_some(text)
}

async fn run_loop(
    shared: Arc<Shared>,
    bin: PathBuf,
    args: Vec<OsString>,
    cwd: PathBuf,
    timing: SupervisorTiming,
) {
    let mut stop = shared.stop.subscribe();
    let version = tokio::select! {
        v = read_version(&bin, timing.version_timeout) => v,
        _ = stopped(&mut stop) => None,
    };
    shared.status.lock().unwrap().version = version;

    while !*stop.borrow() {
        let started = Instant::now();
        {
            let mut s = shared.status.lock().unwrap();
            s.state = ShoesState::Starting;
        }
        shared.last_words.lock().unwrap().take();
        let event = match run_once(&shared, &bin, &args, &cwd, &mut stop, timing).await {
            Ok(end) => {
                // A stop that shutdown or restart_now asked for isn't an
                // error; its last stderr line is just shoes' last log line.
                let restarted = end
                    .pid
                    .is_some_and(|p| shared.restart_pid.load(Ordering::SeqCst) == p);
                let words = shared.last_words.lock().unwrap().take();
                if !(end.stopped || restarted) {
                    let mut status = shared.status.lock().unwrap();
                    // One that never got ready is a failed start: the stop
                    // it follows, if any, is the one to tell of.
                    if status.state == ShoesState::Ready {
                        let now = crate::accounts::now_secs();
                        let mut stops = shared.stops.lock().unwrap();
                        stops.note(now, end.code, end.signal, words.clone());
                    }
                    // The child exited: its last stderr line is the best
                    // clue why.
                    if words.is_some() {
                        status.last_error = words;
                    }
                }
                SupervisorEvent::Exited { code: end.code }
            }
            Err(err) => {
                let error = format!("failed to start {}: {err}", bin.display());
                shared.status.lock().unwrap().last_error = Some(error.clone());
                SupervisorEvent::SpawnFailed { error }
            }
        };
        {
            let mut s = shared.status.lock().unwrap();
            s.state = ShoesState::Exited;
            s.pid = None;
        }
        shared.emit(event);
        if *stop.borrow() {
            break;
        }
        // Registered before the flag check, so a `restart_now` racing it
        // either sets the flag first or wakes this.
        let kicked = shared.kick.notified();
        tokio::pin!(kicked);
        kicked.as_mut().enable();
        if shared.skip_backoff.swap(false, Ordering::SeqCst) {
            continue;
        }
        let delay = {
            let mut s = shared.status.lock().unwrap();
            if started.elapsed() >= timing.reset_after {
                s.restarts = 0;
            }
            let delay = timing.delay(s.restarts);
            s.restarts += 1;
            delay
        };
        tokio::select! {
            _ = tokio::time::sleep(delay) => {}
            _ = &mut kicked => {
                shared.skip_backoff.store(false, Ordering::SeqCst);
            }
            _ = stopped(&mut stop) => {}
        }
    }
    shared.done.send_replace(true);
}

/// How a run ended.
struct RunEnd {
    /// The exit code, `None` when a signal ended the child.
    code: Option<i32>,
    signal: Option<i32>,
    pid: Option<u32>,
    /// Shutdown stopped it.
    stopped: bool,
}

/// Runs one child to exit, or until shutdown stops it, and reads its output
/// throughout: while it runs, through the TERM grace, and for up to
/// [`DRAIN_AFTER_EXIT`] after it exited.
///
/// The child leads its own process group, so stopping it (here, in
/// `restart_now`, or by dropping this future) also stops anything it
/// started.
async fn run_once(
    shared: &Arc<Shared>,
    bin: &PathBuf,
    args: &[OsString],
    cwd: &Path,
    stop: &mut watch::Receiver<bool>,
    timing: SupervisorTiming,
) -> std::io::Result<RunEnd> {
    let mut command = Command::new(bin);
    if let Some(level) = *shared.log_level.lock().unwrap() {
        let inherited = std::env::var("RUST_LOG").ok();
        command.env("RUST_LOG", rust_log(level, inherited.as_deref()));
    }
    let mut child = command
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .process_group(0)
        .spawn()?;
    let pid = child.id();
    let mut group = GroupKill::new(pid);
    {
        let mut status = shared.status.lock().unwrap();
        status.pid = pid;
        // This child started after any pending restart_now, so it already
        // is the fresh start that call asked for.
        shared.skip_backoff.store(false, Ordering::SeqCst);
        shared.restart_pid.store(0, Ordering::SeqCst);
    }
    let now = crate::accounts::now_millis();
    shared.lines.lock().unwrap().started(now);
    if let Some(pid) = pid {
        shared.emit(SupervisorEvent::Spawned { pid });
    }

    let piped = || std::io::Error::other("child output not piped");
    let mut out = LineReader::new(child.stdout.take().ok_or_else(piped)?);
    let mut err = LineReader::new(child.stderr.take().ok_or_else(piped)?);
    let (mut out_done, mut err_done) = (false, false);
    let reset = tokio::time::sleep(timing.reset_after);
    tokio::pin!(reset);
    let mut reset_fired = false;
    let mut exited = false;
    let (mut code, mut signal) = (None, None);
    let mut stopping = false;
    // Armed once shutdown sends SIGTERM, then once the child exits.
    let far = Instant::now() + Duration::from_secs(365 * 24 * 3600);
    let kill_at = tokio::time::sleep_until(far);
    tokio::pin!(kill_at);
    let drain_until = tokio::time::sleep_until(far);
    tokio::pin!(drain_until);

    while !(exited && out_done && err_done) {
        tokio::select! {
            _ = stopped(stop), if !stopping && !exited => {
                stopping = true;
                group.signal(Signal::SIGTERM);
                kill_at.as_mut().reset(Instant::now() + timing.term_grace);
            }
            _ = &mut kill_at, if stopping && !exited => {
                group.signal(Signal::SIGKILL);
                let _ = child.start_kill();
                kill_at.as_mut().reset(far);
            }
            line = out.next(), if !out_done => match line {
                Some(l) => handle_line(shared, &l, false),
                None => out_done = true,
            },
            line = err.next(), if !err_done => match line {
                Some(l) => handle_line(shared, &l, true),
                None => err_done = true,
            },
            status = child.wait(), if !exited => {
                exited = true;
                if let Ok(status) = status {
                    (code, signal) = (status.code(), status.signal());
                }
                drain_until.as_mut().reset(Instant::now() + DRAIN_AFTER_EXIT);
            }
            _ = &mut drain_until, if exited => {
                // Something the child started still holds its output. It
                // keeps the group alive (and its id taken), so end it there.
                group.kill();
                break;
            }
            _ = &mut reset, if !reset_fired => {
                reset_fired = true;
                shared.status.lock().unwrap().restarts = 0;
            }
        }
    }
    // Reaped: its group id may be reused from now on.
    group.disarm();
    Ok(RunEnd {
        code,
        signal,
        pid,
        stopped: stopping,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_line_recognizes_each_outcome() {
        assert_eq!(parse_line("Servers ready"), OutputEvent::Ready);
        assert_eq!(
            parse_line("Reload rejected; current servers retained: boom"),
            OutputEvent::RejectedRetained("boom".into())
        );
        assert_eq!(
            parse_line("Reload rejected; previous servers restored: bad yaml"),
            OutputEvent::RejectedRestored("bad yaml".into())
        );
        assert_eq!(
            parse_line("shoes: Reload activation failed: port taken"),
            OutputEvent::ActivationFailed("port taken".into())
        );
        assert_eq!(parse_line("something else"), OutputEvent::Other);
    }

    // As panel-0.3.8-6 writes them (logging.rs, certificates/acme.rs `failure`
    // and certificates/runtime.rs `watch_files`).
    const ACME_FAILED: &str = "[2026-12-15T16:47:27.432 ERROR shoes::certificates::acme] Certificate source web ACME attempt failed (state_dir '/etc/shoes/acme'): CA rejected request: rateLimited (status Some(429)); retry in 3600 seconds; retaining last good certificate";
    const FILES_FAILED: &str = "[2026-12-15T16:47:27.432 ERROR shoes::certificates::runtime] Certificate source @files-0 update failed: certificate file '/c.pem' and private key file '/k.pem': invalid or mismatched certificate/private key; retrying and retaining last good pair (expired certificates are not served)";

    #[test]
    fn parse_line_reads_a_failed_renewal() {
        assert_eq!(
            parse_line(ACME_FAILED),
            OutputEvent::RenewalFailed {
                source: "web".into(),
                reason: "CA rejected request: rateLimited (status Some(429))".into(),
                retry_in: Some(3600),
            }
        );
        assert_eq!(
            parse_line(FILES_FAILED),
            OutputEvent::RenewalFailed {
                source: "@files-0".into(),
                reason: "certificate file '/c.pem' and private key file '/k.pem': invalid or mismatched certificate/private key".into(),
                retry_in: None,
            }
        );
    }

    #[test]
    fn parse_line_leaves_other_certificate_lines() {
        for line in [
            // Not from shoes' certificates, or not where the message starts.
            &ACME_FAILED.replace("shoes::certificates::acme", "shoes::tcp"),
            &ACME_FAILED.replace("] Certificate", "] x Certificate"),
            &ACME_FAILED[ACME_FAILED.find("Certificate").unwrap()..],
            // Another shape.
            &ACME_FAILED.replace("3600 seconds", "an hour"),
            &FILES_FAILED.replace("; retrying", "; trying"),
            "[2026-12-15T16:47:27.432 INFO shoes::certificates::runtime] Certificate source web rotated",
        ] {
            assert_eq!(parse_line(line), OutputEvent::Other, "{line}");
        }
    }

    #[test]
    fn the_last_failed_renewal_of_each_source_is_kept() {
        let shared = Shared::new();
        let mut sink = Vec::new();
        for line in [
            ACME_FAILED,
            FILES_FAILED,
            &ACME_FAILED.replace("rateLimited", "dns"),
        ] {
            handle_line_to(&shared, line, true, &mut sink);
        }
        let failed = shared.failed_renewals.lock().unwrap();
        assert_eq!(failed.len(), 2);
        assert!(failed["web"].reason.contains("dns"));
        // Still shoes' last words, should it exit now.
        assert!(shared.last_words.lock().unwrap().take().is_some());
        assert_eq!(shared.status.lock().unwrap().last_error, None);
    }

    /// A log sink whose reader went away (EPIPE).
    struct BrokenPipe;

    impl Write for BrokenPipe {
        fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
            Err(std::io::ErrorKind::BrokenPipe.into())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Err(std::io::ErrorKind::BrokenPipe.into())
        }
    }

    fn test_shared() -> Shared {
        Shared::new()
    }

    #[test]
    fn broken_passthrough_does_not_panic() {
        let shared = test_shared();
        handle_line_to(&shared, "starting up", true, &mut BrokenPipe);
        handle_line_to(&shared, "Servers ready", false, &mut BrokenPipe);
        assert_eq!(shared.status.lock().unwrap().state, ShoesState::Ready);
        assert_eq!(
            shared
                .lines
                .lock()
                .unwrap()
                .raw()
                .last()
                .map(String::as_str),
            Some("Servers ready")
        );
    }

    #[test]
    fn stderr_lines_wait_for_exit_but_rejections_report_at_once() {
        let shared = test_shared();
        // An apply in flight.
        shared.apply_windows.fetch_add(1, Ordering::SeqCst);
        handle_line_to(&shared, "INFO shoes: starting", true, &mut Vec::new());
        assert_eq!(shared.status.lock().unwrap().last_error, None);
        let rejected = "Reload rejected; current servers retained: bad yaml";
        handle_line_to(&shared, rejected, true, &mut Vec::new());
        assert_eq!(
            shared.status.lock().unwrap().last_error.as_deref(),
            Some(rejected)
        );
        handle_line_to(&shared, "Servers ready", false, &mut Vec::new());
        assert_eq!(shared.status.lock().unwrap().last_error, None);
    }

    /// shoes 0.3.7 reloads on its own when a remote rule source refreshes.
    /// With no apply in flight its answers are logged, and leave the status
    /// and the event stream alone.
    #[test]
    fn unprompted_reload_answers_are_logged_and_ignored() {
        let shared = test_shared();
        let mut rx = shared.events.subscribe();
        let mut log = Vec::new();
        handle_line_to(&shared, "Servers ready", false, &mut log);
        assert_eq!(shared.status.lock().unwrap().state, ShoesState::Ready);
        assert_eq!(
            rx.try_recv(),
            Ok(SupervisorEvent::Output(OutputEvent::Ready))
        );
        let exited = "shoes: earlier failure";
        shared.status.lock().unwrap().last_error = Some(exited.to_string());

        handle_line_to(&shared, "Servers ready", false, &mut log);
        let rejected = "Reload rejected; current servers retained: remote rules";
        handle_line_to(&shared, rejected, true, &mut log);
        let restored = "Reload rejected; previous servers restored: remote rules";
        handle_line_to(&shared, restored, true, &mut log);
        assert_eq!(
            shared.status.lock().unwrap().last_error.as_deref(),
            Some(exited)
        );
        assert!(rx.try_recv().is_err(), "no event for an unprompted answer");
        let log = String::from_utf8(log).unwrap();
        assert!(
            log.contains("shoes-admin: info: shoes reloaded with no apply in flight"),
            "{log}"
        );
        assert!(
            log.contains("rejected a reload no apply asked for; ignored: remote rules"),
            "{log}"
        );
        // Still in the ring, for the panel's log view.
        assert_eq!(
            shared
                .lines
                .lock()
                .unwrap()
                .raw()
                .last()
                .map(String::as_str),
            Some(restored)
        );
    }

    #[test]
    fn answers_inside_an_apply_window_count() {
        let shared = Arc::new(test_shared());
        let sup = Supervisor {
            _stop_on_drop: Arc::new(StopOnDrop(shared.clone())),
            shared,
            timing: SupervisorTiming::production(),
        };
        let shared = &sup.shared;
        handle_line_to(shared, "Servers ready", false, &mut Vec::new());
        let mut rx = shared.events.subscribe();
        let window = sup.apply_window();
        let nested = sup.apply_window();
        drop(nested);
        let rejected = "Reload rejected; current servers retained: bad";
        handle_line_to(shared, rejected, true, &mut Vec::new());
        assert_eq!(
            shared.status.lock().unwrap().last_error.as_deref(),
            Some(rejected)
        );
        assert_eq!(
            rx.try_recv(),
            Ok(SupervisorEvent::Output(OutputEvent::RejectedRetained(
                "bad".into()
            )))
        );
        handle_line_to(shared, "Servers ready", false, &mut Vec::new());
        assert_eq!(shared.status.lock().unwrap().last_error, None);
        assert_eq!(
            rx.try_recv(),
            Ok(SupervisorEvent::Output(OutputEvent::Ready))
        );
        // The last guard dropped closes the window.
        drop(window);
        handle_line_to(shared, rejected, true, &mut Vec::new());
        assert_eq!(shared.status.lock().unwrap().last_error, None);
        assert!(rx.try_recv().is_err());
    }

    async fn read_lines(input: &[u8]) -> Vec<String> {
        // A small buffer, so lines span several reads.
        let mut r = LineReader::from_buffered(BufReader::with_capacity(7, input));
        let mut lines = Vec::new();
        while let Some(l) = r.next().await {
            lines.push(l);
        }
        lines
    }

    /// One `\n`, then one `\r`, are stripped: no more.
    #[tokio::test]
    async fn line_endings_strip_one_cr() {
        assert_eq!(
            read_lines(b"a\r\nb\r\r\nc\n\nd\re\r").await,
            ["a", "b\r", "c", "", "d\re"]
        );
    }

    #[tokio::test]
    async fn long_lines_are_cut_and_marked() {
        let mut input = vec![b'x'; MAX_LINE + 1000];
        input.extend_from_slice(b"\r\nnext\n");
        input.extend(std::iter::repeat_n(b'y', MAX_LINE));
        input.extend_from_slice(b"\n");
        let lines = read_lines(&input).await;
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0], format!("{}{TRUNCATED}", "x".repeat(MAX_LINE)));
        assert_eq!(lines[1], "next");
        // Exactly the limit is kept whole.
        assert_eq!(lines[2], "y".repeat(MAX_LINE));
    }

    #[test]
    fn backoff_ladder() {
        let secs: Vec<u64> = (0..6).map(|n| backoff_for(n).as_secs()).collect();
        assert_eq!(secs, [1, 2, 5, 10, 30, 30]);
    }
}
