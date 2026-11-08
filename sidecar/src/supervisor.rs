//! Runs stock shoes as a child process, tracks its state from its output and
//! restarts it with backoff.

use std::collections::VecDeque;
use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use nix::sys::signal::{Signal, kill};
use nix::unistd::Pid;
use serde::Serialize;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Command;
use tokio::sync::{Notify, broadcast, watch};
use tokio::time::Instant;

const RING_CAPACITY: usize = 200;
const EVENT_CAPACITY: usize = 64;

/// What a shoes output line means. Milestone 2's reload pipeline consumes this.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OutputEvent {
    Ready,
    RejectedRetained(String),
    RejectedRestored(String),
    ActivationFailed(String),
    Other,
}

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
    OutputEvent::Other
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ShoesState {
    Starting,
    Ready,
    Exited,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ShoesStatus {
    pub state: ShoesState,
    pub pid: Option<u32>,
    pub restarts: u32,
    pub version: Option<String>,
    pub last_error: Option<String>,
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
}

impl SupervisorTiming {
    pub const fn production() -> Self {
        Self {
            unit: Duration::from_secs(1),
            reset_after: Duration::from_secs(60),
            term_grace: Duration::from_secs(10),
        }
    }

    /// One backoff second lasts `unit`; the reset window stays 60 units and
    /// the TERM grace 10.
    pub fn scaled(unit: Duration) -> Self {
        Self {
            unit,
            reset_after: unit * 60,
            term_grace: unit * 10,
        }
    }

    fn delay(&self, attempt: u32) -> Duration {
        self.unit * backoff_for(attempt).as_secs() as u32
    }
}

struct Shared {
    status: Mutex<ShoesStatus>,
    lines: Mutex<VecDeque<String>>,
    /// Latest stderr line of the current run. shoes logs everything (INFO
    /// included) to stderr, so this only becomes `last_error` on exit.
    last_stderr: Mutex<Option<String>>,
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
            }),
            lines: Mutex::new(VecDeque::with_capacity(RING_CAPACITY)),
            last_stderr: Mutex::new(None),
            stop: watch::channel(false).0,
            done: watch::channel(false).0,
            events: broadcast::channel(EVENT_CAPACITY).0,
            kick: Notify::new(),
            skip_backoff: AtomicBool::new(false),
            apply_windows: AtomicUsize::new(0),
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

#[derive(Clone)]
pub struct Supervisor {
    shared: Arc<Shared>,
    timing: SupervisorTiming,
}

impl Supervisor {
    /// Runs `bin args` in `cwd`. The hub passes its config dir, where
    /// `shoes check` also runs, so a relative path in the config (a PEM
    /// `path`, `cache_file_path`) means the same file to both.
    pub fn start(bin: PathBuf, args: Vec<OsString>, cwd: PathBuf) -> Supervisor {
        Self::start_with_timing(bin, args, cwd, SupervisorTiming::production())
    }

    pub fn start_with_timing(
        bin: PathBuf,
        args: Vec<OsString>,
        cwd: PathBuf,
        timing: SupervisorTiming,
    ) -> Supervisor {
        let shared = Arc::new(Shared::new());
        tokio::spawn(run_loop(shared.clone(), bin, args, cwd, timing));
        Supervisor { shared, timing }
    }

    pub fn status(&self) -> ShoesStatus {
        self.shared.status.lock().unwrap().clone()
    }

    pub fn recent_lines(&self) -> Vec<String> {
        self.shared.lines.lock().unwrap().iter().cloned().collect()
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

    /// Restarts shoes at once: SIGTERMs a running child (SIGKILL after the
    /// TERM grace, should it ignore that), or cuts a pending backoff short.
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
                let _ = kill(Pid::from_raw(pid as i32), Signal::SIGTERM);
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

    /// Stops the restart loop and the child (SIGTERM, then SIGKILL after the
    /// TERM grace, 10 s in production).
    pub fn shutdown(&self) -> impl Future<Output = ()> + use<> {
        let shared = self.shared.clone();
        async move {
            shared.stop.send_replace(true);
            let mut done = shared.done.subscribe();
            let _ = done.wait_for(|d| *d).await;
        }
    }
}

/// SIGKILLs `pid` after `grace` if it still is the supervised child.
async fn kill_after_grace(shared: Arc<Shared>, pid: u32, grace: Duration) {
    tokio::time::sleep(grace).await;
    // Under the status lock, against the run loop recording a new child. A
    // pid still recorded is that child, or one reaped moments ago whose
    // pipes are still draining (its pid is not reused that fast in practice).
    // Its replacement, if any, has a new pid.
    let status = shared.status.lock().unwrap();
    if status.pid == Some(pid) {
        let _ = kill(Pid::from_raw(pid as i32), Signal::SIGKILL);
    }
}

/// Resolves once shutdown was requested. (Returns `()` so no watch guard is
/// held across other awaits, which would make the futures non-Send.)
async fn stopped(rx: &mut watch::Receiver<bool>) {
    let _ = rx.wait_for(|s| *s).await;
}

/// Line reader tolerant of invalid UTF-8 (decoded lossily). Only EOF, or a
/// second consecutive read error, ends the stream.
struct LineReader<R> {
    reader: BufReader<R>,
    buf: Vec<u8>,
    last_failed: bool,
}

impl<R: AsyncRead + Unpin> LineReader<R> {
    fn new(reader: R) -> Self {
        Self {
            reader: BufReader::new(reader),
            buf: Vec::new(),
            last_failed: false,
        }
    }

    /// Cancel-safe: partial data stays in `buf` until a full line is read.
    async fn next(&mut self) -> Option<String> {
        loop {
            match self.reader.read_until(b'\n', &mut self.buf).await {
                Ok(0) if self.buf.is_empty() => return None,
                Ok(_) => {
                    self.last_failed = false;
                    while matches!(self.buf.last(), Some(b'\n' | b'\r')) {
                        self.buf.pop();
                    }
                    let line = String::from_utf8_lossy(&self.buf).into_owned();
                    self.buf.clear();
                    return Some(line);
                }
                Err(_) if self.last_failed => return None,
                Err(_) => self.last_failed = true,
            }
        }
    }
}

fn push_line(shared: &Shared, line: &str) {
    let mut ring = shared.lines.lock().unwrap();
    if ring.len() == RING_CAPACITY {
        ring.pop_front();
    }
    ring.push_back(line.to_string());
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
    push_line(shared, line);
    let event = parse_line(line);
    if let Some(note) = unprompted(shared, &event) {
        let _ = writeln!(out, "{note}");
        return;
    }
    update_status(shared, line, &event, is_stderr);
    // After the status update (lock released), so subscribers never read a
    // status older than the event.
    if event != OutputEvent::Other {
        shared.emit(SupervisorEvent::Output(event));
    }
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
        OutputEvent::RejectedRetained(_)
        | OutputEvent::RejectedRestored(_)
        | OutputEvent::ActivationFailed(_) => status.last_error = Some(line.to_string()),
        OutputEvent::Other => {
            if is_stderr {
                *shared.last_stderr.lock().unwrap() = Some(line.to_string());
            }
        }
    }
}

async fn read_version(bin: &PathBuf) -> Option<String> {
    let out = Command::new(bin)
        // One line, `shoes 0.3.7`; `--version` prints three since 0.3.7.
        .arg("-V")
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output()
        .await
        .ok()?;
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
        v = read_version(&bin) => v,
        _ = stopped(&mut stop) => None,
    };
    shared.status.lock().unwrap().version = version;

    while !*stop.borrow() {
        let started = Instant::now();
        {
            let mut s = shared.status.lock().unwrap();
            s.state = ShoesState::Starting;
        }
        *shared.last_stderr.lock().unwrap() = None;
        let event = match run_once(&shared, &bin, &args, &cwd, &mut stop, timing).await {
            Ok(code) => {
                // The child exited: its last stderr line is the best clue why.
                if let Some(line) = shared.last_stderr.lock().unwrap().take() {
                    shared.status.lock().unwrap().last_error = Some(line);
                }
                SupervisorEvent::Exited { code }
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

/// Runs one child to exit (or until shutdown asks it to stop) and returns its
/// exit code, `None` when a signal ended it.
async fn run_once(
    shared: &Arc<Shared>,
    bin: &PathBuf,
    args: &[OsString],
    cwd: &Path,
    stop: &mut watch::Receiver<bool>,
    timing: SupervisorTiming,
) -> std::io::Result<Option<i32>> {
    let mut child = Command::new(bin)
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let pid = child.id();
    {
        let mut status = shared.status.lock().unwrap();
        status.pid = pid;
        // This child started after any pending restart_now, so it already
        // is the fresh start that call asked for.
        shared.skip_backoff.store(false, Ordering::SeqCst);
    }
    if let Some(pid) = pid {
        shared.emit(SupervisorEvent::Spawned { pid });
    }

    let mut out = LineReader::new(child.stdout.take().expect("piped"));
    let mut err = LineReader::new(child.stderr.take().expect("piped"));
    let (mut out_done, mut err_done) = (false, false);
    let reset = tokio::time::sleep(timing.reset_after);
    tokio::pin!(reset);
    let mut reset_fired = false;
    let mut exited = false;
    let mut code = None;

    while !(exited && out_done && err_done) {
        tokio::select! {
            _ = stopped(stop) => {
                let code = terminate(&mut child, timing.term_grace).await;
                // Pick up anything the child printed on its way out.
                drain(shared, &mut out, &mut err).await;
                return Ok(code);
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
                code = status.ok().and_then(|s| s.code());
            }
            _ = &mut reset, if !reset_fired => {
                reset_fired = true;
                shared.status.lock().unwrap().restarts = 0;
            }
        }
    }
    Ok(code)
}

async fn drain(
    shared: &Shared,
    out: &mut LineReader<tokio::process::ChildStdout>,
    err: &mut LineReader<tokio::process::ChildStderr>,
) {
    let _ = tokio::time::timeout(Duration::from_millis(200), async {
        while let Some(l) = out.next().await {
            handle_line(shared, &l, false);
        }
        while let Some(l) = err.next().await {
            handle_line(shared, &l, true);
        }
    })
    .await;
}

/// Stops the child and returns its exit code (`None` when a signal ended it).
async fn terminate(child: &mut tokio::process::Child, grace: Duration) -> Option<i32> {
    if let Some(pid) = child.id() {
        let _ = kill(Pid::from_raw(pid as i32), Signal::SIGTERM);
        if let Ok(status) = tokio::time::timeout(grace, child.wait()).await {
            return status.ok().and_then(|s| s.code());
        }
    }
    let _ = child.kill().await;
    child.wait().await.ok().and_then(|s| s.code())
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
            shared.lines.lock().unwrap().back().map(String::as_str),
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
            shared.lines.lock().unwrap().back().map(String::as_str),
            Some(restored)
        );
    }

    #[test]
    fn answers_inside_an_apply_window_count() {
        let sup = Supervisor {
            shared: Arc::new(test_shared()),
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

    #[test]
    fn backoff_ladder() {
        let secs: Vec<u64> = (0..6).map(|n| backoff_for(n).as_secs()).collect();
        assert_eq!(secs, [1, 2, 5, 10, 30, 30]);
    }
}
