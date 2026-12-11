//! Runs an agent's JavaScript for the MCP server (spec 34), away from the hub.
//!
//! Each run is a process of its own: this binary again, as `shoes-admin
//! sandbox`, with an empty environment and QuickJS inside. The code has the
//! language and a few globals (`hub`, `spec`, `console`, `crypto`): no network,
//! files, timers or modules. All it can do is ask for a method by name; the hub, on
//! the other end of the pipe, decides and answers ([`Session::next`],
//! [`Session::answer`]). So no credential is ever in the process, and code
//! that loops, eats memory or crashes the engine ends its own process and not
//! the hub, which the proxy depends on.
//!
//! The process also gives up what code has no use for, in case of a hole in
//! the engine: it can't open a file or a socket, write a file or (on Linux)
//! start a process ([`confine`]).
//!
//! The two sides talk in lines of JSON. The hub sends `{code, spec}`; the
//! child sends any number of `{call, args}`, each answered by `{ok}` or
//! `{error: {message, details}}`, then one `{result, logs}` or `{error, logs}`.

use std::cell::RefCell;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Context as _;
use nix::sys::resource::{Resource, setrlimit};
use rquickjs::{CatchResultExt, Context, Function, Promise, Runtime};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::accounts::random_bytes;

/// The hidden subcommand that runs [`child`].
pub const SUBCOMMAND: &str = "sandbox";

/// Runs at once, whoever asks.
const RUNS: usize = 8;
/// How long a run waits for one of them to end.
const QUEUE_WAIT: Duration = Duration::from_secs(10);
/// How long the code itself may run; what it waits for the hub isn't counted.
const CODE_TIME: Duration = Duration::from_secs(10);
/// What the code may keep in memory.
const HEAP: usize = 64 << 20;
const STACK: usize = 512 << 10;
/// Random bytes in one go; a browser's `getRandomValues` has the same limit.
const MAX_RANDOM: usize = 64 << 10;
/// The longest line taken from the child: a call, or what the code returns.
const MAX_LINE: u64 = 4 << 20;

/// Starts runs; clones share the limit on how many.
#[derive(Clone)]
pub struct Sandbox {
    binary: PathBuf,
    runs: Arc<Semaphore>,
    code_time: Duration,
}

impl Sandbox {
    /// Runs code in `binary`, which must be shoes-admin.
    pub fn new(binary: PathBuf) -> Self {
        Sandbox {
            binary,
            runs: Arc::new(Semaphore::new(RUNS)),
            code_time: CODE_TIME,
        }
    }

    /// Runs code in this very binary: on Linux even after an upgrade has
    /// replaced the file it was started from.
    pub fn in_this_binary() -> anyhow::Result<Self> {
        Ok(Self::new(if cfg!(target_os = "linux") {
            "/proc/self/exe".into()
        } else {
            std::env::current_exe().context("finding this binary")?
        }))
    }

    /// With another limit on the code's own time, for tests.
    pub fn with_code_time(mut self, code_time: Duration) -> Self {
        self.code_time = code_time;
        self
    }

    /// Starts `code` with `spec`, JSON the code reads as the object `spec`.
    pub async fn start(&self, code: &str, spec: &str) -> Result<Session, Failure> {
        let permit = tokio::time::timeout(QUEUE_WAIT, self.runs.clone().acquire_owned())
            .await
            .map_err(|_| Failure::Busy)?
            .map_err(|e| Failure::Internal(e.into()))?;
        let mut child = Command::new(&self.binary)
            .arg(SUBCOMMAND)
            .env_clear()
            .current_dir("/")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .context("starting the sandbox")
            .map_err(Failure::Internal)?;
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return Err(Failure::Internal(anyhow::anyhow!(
                "the sandbox has no pipes"
            )));
        };
        let mut session = Session {
            _child: child,
            stdin,
            stdout: BufReader::new(stdout),
            left: self.code_time,
            _permit: permit,
        };
        session.send(&json!({ "code": code, "spec": spec })).await?;
        Ok(session)
    }
}

/// Why a run ended without an answer of its own.
#[derive(Debug)]
pub enum Failure {
    /// Too many runs.
    Busy,
    /// The code used up its time.
    TimedOut,
    /// A call or the result is longer than [`MAX_LINE`].
    TooLong,
    /// The process ended.
    Died,
    Internal(anyhow::Error),
}

/// What the code does next.
#[derive(Debug)]
pub enum Event {
    /// It calls a method and waits for [`Session::answer`].
    Call { method: String, args: Value },
    /// It ended.
    Done(Done),
}

#[derive(Debug, Deserialize)]
pub struct Done {
    /// What it returned; `None` when that is `undefined`.
    #[serde(default, deserialize_with = "given")]
    pub result: Option<Value>,
    /// What it threw.
    pub error: Option<Thrown>,
    #[serde(default)]
    pub logs: Vec<String>,
}

/// A field that is there, `null` included.
fn given<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(d).map(Some)
}

#[derive(Debug, Deserialize)]
pub struct Thrown {
    pub message: String,
    /// Where in the code, from 1.
    pub line: Option<u32>,
    /// The `details` of a refused call.
    pub details: Option<Value>,
}

/// A call the hub refuses: the `Error` the code gets.
#[derive(Debug)]
pub struct Refusal {
    pub message: String,
    pub details: Option<Value>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Line {
    Call { call: String, args: Value },
    Done(Done),
}

/// One run; dropping it ends the process.
pub struct Session {
    _child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    /// What is left of the code's own time.
    left: Duration,
    _permit: OwnedSemaphorePermit,
}

impl Session {
    pub async fn next(&mut self) -> Result<Event, Failure> {
        let started = Instant::now();
        let mut line = Vec::new();
        let mut limited = (&mut self.stdout).take(MAX_LINE);
        tokio::time::timeout(self.left, limited.read_until(b'\n', &mut line))
            .await
            .map_err(|_| Failure::TimedOut)?
            .map_err(|_| Failure::Died)?;
        self.left = self.left.saturating_sub(started.elapsed());
        if line.last() != Some(&b'\n') {
            return Err(if line.len() as u64 == MAX_LINE {
                Failure::TooLong
            } else {
                Failure::Died
            });
        }
        match serde_json::from_slice(&line) {
            Ok(Line::Call { call, args }) => Ok(Event::Call { method: call, args }),
            Ok(Line::Done(done)) => Ok(Event::Done(done)),
            Err(e) => Err(Failure::Internal(e.into())),
        }
    }

    pub async fn answer(&mut self, answer: Result<Value, Refusal>) -> Result<(), Failure> {
        self.send(&match answer {
            Ok(v) => json!({ "ok": v }),
            Err(Refusal { message, details }) => {
                json!({ "error": { "message": message, "details": details } })
            }
        })
        .await
    }

    async fn send(&mut self, v: &Value) -> Result<(), Failure> {
        let mut line = v.to_string();
        line.push('\n');
        tokio::time::timeout(self.left, self.stdin.write_all(line.as_bytes()))
            .await
            .map_err(|_| Failure::TimedOut)?
            .map_err(|_| Failure::Died)
    }
}

/// The child: one program from stdin, its calls and its end on stdout.
pub fn child() -> anyhow::Result<()> {
    confine()?;
    let mut program = String::new();
    std::io::stdin().lock().read_line(&mut program)?;
    let done = evaluate(program).unwrap_or_else(|message| {
        json!({ "error": { "message": message }, "logs": [] }).to_string()
    });
    send_line(&done)?;
    Ok(())
}

/// Gives up, for good, what running code never needs. The pipes stay open.
fn confine() -> anyhow::Result<()> {
    // A backstop: the hub ends a run by the clock, unless the hub is gone.
    let seconds = CODE_TIME.as_secs() + 1;
    let mut limits = vec![
        (Resource::RLIMIT_CPU, seconds),
        (Resource::RLIMIT_CORE, 0),
        (Resource::RLIMIT_FSIZE, 0),
        (Resource::RLIMIT_NOFILE, 0),
    ];
    #[cfg(target_os = "linux")]
    limits.push((Resource::RLIMIT_NPROC, 0));
    for (what, most) in limits.drain(..) {
        setrlimit(what, most, most).with_context(|| format!("limiting {what:?}"))?;
    }
    Ok(())
}

fn send_line(line: &str) -> std::io::Result<()> {
    let mut out = std::io::stdout().lock();
    writeln!(out, "{line}")?;
    out.flush()
}

/// Sends a call and waits for its answer. Without a hub there is no one to
/// run for.
fn exchange(line: &str) -> String {
    let mut answer = String::new();
    let asked = send_line(line).and_then(|()| std::io::stdin().lock().read_line(&mut answer));
    match asked {
        Ok(n) if n > 0 => answer,
        _ => std::process::exit(1),
    }
}

/// Runs the program to its last line, or says why there is none: the prelude
/// catches all that the code throws, so this is the engine's doing.
fn evaluate(program: String) -> Result<String, String> {
    let engine = |e: rquickjs::Error| format!("The code couldn't run: {e}");
    let runtime = Runtime::new().map_err(engine)?;
    runtime.set_memory_limit(HEAP);
    runtime.set_max_stack_size(STACK);
    let context = Context::full(&runtime).map_err(engine)?;
    let program = RefCell::new(program);
    context.with(|ctx| {
        let run = || -> rquickjs::Result<Promise> {
            let prelude: Function = ctx.eval(include_str!("sandbox.js"))?;
            let exchange = Function::new(ctx.clone(), |line: String| exchange(&line))?;
            let random = Function::new(ctx.clone(), |n: usize| random_bytes(n.min(MAX_RANDOM)))?;
            prelude.call((program.take(), exchange, random))
        };
        match run().and_then(|p| p.finish::<String>()) {
            Err(rquickjs::Error::WouldBlock) => {
                Err("The code waits for something that never happens".into())
            }
            other => other.catch(&ctx).map_err(|e| {
                let text = e.to_string();
                if text.contains("out of memory") {
                    format!("The code ran out of memory ({} MB)", HEAP >> 20)
                } else {
                    format!("The code stopped: {}", text.trim())
                }
            }),
        }
    })
}
