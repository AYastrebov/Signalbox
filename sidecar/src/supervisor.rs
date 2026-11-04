//! Runs stock shoes as a child process, tracks its state from its output and
//! restarts it with backoff.

use std::collections::VecDeque;
use std::ffi::OsString;
use std::io::Write;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use nix::sys::signal::{Signal, kill};
use nix::unistd::Pid;
use serde::Serialize;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Command;
use tokio::sync::watch;
use tokio::time::Instant;

const RING_CAPACITY: usize = 200;
const TERM_GRACE: Duration = Duration::from_secs(10);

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
}

impl SupervisorTiming {
    pub const fn production() -> Self {
        Self {
            unit: Duration::from_secs(1),
            reset_after: Duration::from_secs(60),
        }
    }

    /// One backoff second lasts `unit`; the reset window stays 60 units.
    pub fn scaled(unit: Duration) -> Self {
        Self {
            unit,
            reset_after: unit * 60,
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
}

#[derive(Clone)]
pub struct Supervisor {
    shared: Arc<Shared>,
}

impl Supervisor {
    pub fn start(bin: PathBuf, args: Vec<OsString>) -> Supervisor {
        Self::start_with_timing(bin, args, SupervisorTiming::production())
    }

    pub fn start_with_timing(
        bin: PathBuf,
        args: Vec<OsString>,
        timing: SupervisorTiming,
    ) -> Supervisor {
        let shared = Arc::new(Shared {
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
        });
        tokio::spawn(run_loop(shared.clone(), bin, args, timing));
        Supervisor { shared }
    }

    pub fn status(&self) -> ShoesStatus {
        self.shared.status.lock().unwrap().clone()
    }

    pub fn recent_lines(&self) -> Vec<String> {
        self.shared.lines.lock().unwrap().iter().cloned().collect()
    }

    /// Stops the restart loop and the child (SIGTERM, then SIGKILL after 10 s).
    pub fn shutdown(&self) -> impl Future<Output = ()> + use<> {
        let shared = self.shared.clone();
        async move {
            shared.stop.send_replace(true);
            let mut done = shared.done.subscribe();
            let _ = done.wait_for(|d| *d).await;
        }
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
    let mut status = shared.status.lock().unwrap();
    match parse_line(line) {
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
        .arg("--version")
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
        match run_once(&shared, &bin, &args, &mut stop, timing).await {
            Ok(()) => {
                // The child exited: its last stderr line is the best clue why.
                if let Some(line) = shared.last_stderr.lock().unwrap().take() {
                    shared.status.lock().unwrap().last_error = Some(line);
                }
            }
            Err(err) => {
                let mut s = shared.status.lock().unwrap();
                s.last_error = Some(format!("failed to start {}: {err}", bin.display()));
            }
        }
        {
            let mut s = shared.status.lock().unwrap();
            s.state = ShoesState::Exited;
            s.pid = None;
        }
        if *stop.borrow() {
            break;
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
            _ = stopped(&mut stop) => {}
        }
    }
    shared.done.send_replace(true);
}

/// Runs one child to exit (or until shutdown asks it to stop).
async fn run_once(
    shared: &Arc<Shared>,
    bin: &PathBuf,
    args: &[OsString],
    stop: &mut watch::Receiver<bool>,
    timing: SupervisorTiming,
) -> std::io::Result<()> {
    let mut child = Command::new(bin)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    shared.status.lock().unwrap().pid = child.id();

    let mut out = LineReader::new(child.stdout.take().expect("piped"));
    let mut err = LineReader::new(child.stderr.take().expect("piped"));
    let (mut out_done, mut err_done) = (false, false);
    let reset = tokio::time::sleep(timing.reset_after);
    tokio::pin!(reset);
    let mut reset_fired = false;
    let mut exited = false;

    while !(exited && out_done && err_done) {
        tokio::select! {
            _ = stopped(stop) => {
                terminate(&mut child).await;
                // Pick up anything the child printed on its way out.
                drain(shared, &mut out, &mut err).await;
                return Ok(());
            }
            line = out.next(), if !out_done => match line {
                Some(l) => handle_line(shared, &l, false),
                None => out_done = true,
            },
            line = err.next(), if !err_done => match line {
                Some(l) => handle_line(shared, &l, true),
                None => err_done = true,
            },
            _ = child.wait(), if !exited => exited = true,
            _ = &mut reset, if !reset_fired => {
                reset_fired = true;
                shared.status.lock().unwrap().restarts = 0;
            }
        }
    }
    Ok(())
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

async fn terminate(child: &mut tokio::process::Child) {
    if let Some(pid) = child.id() {
        let _ = kill(Pid::from_raw(pid as i32), Signal::SIGTERM);
        if tokio::time::timeout(TERM_GRACE, child.wait()).await.is_ok() {
            return;
        }
    }
    let _ = child.kill().await;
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
        Shared {
            status: Mutex::new(ShoesStatus {
                state: ShoesState::Starting,
                pid: None,
                restarts: 0,
                version: None,
                last_error: None,
            }),
            lines: Mutex::new(VecDeque::new()),
            last_stderr: Mutex::new(None),
            stop: watch::channel(false).0,
            done: watch::channel(false).0,
        }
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

    #[test]
    fn backoff_ladder() {
        let secs: Vec<u64> = (0..6).map(|n| backoff_for(n).as_secs()).collect();
        assert_eq!(secs, [1, 2, 5, 10, 30, 30]);
    }
}
