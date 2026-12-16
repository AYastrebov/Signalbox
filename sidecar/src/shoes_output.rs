//! What the hub remembers of shoes' output (spec 36, stage 3): the last lines
//! with the time each came in, and how shoes last stopped by itself. In memory
//! only: the service log has the rest.

use std::collections::VecDeque;

use nix::sys::signal::Signal;
use serde::Serialize;
use utoipa::ToSchema;

/// The most lines kept, and the most bytes of them.
const MAX_LINES: usize = 1000;
const MAX_BYTES: usize = 1024 * 1024;
/// The most kept of a stop's message.
const MAX_MESSAGE: usize = 1000;
const DAY: i64 = 24 * 3600;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum RecentKind {
    Line,
    /// shoes started here; not something it wrote.
    Started,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum LineLevel {
    Error,
    Warning,
    Info,
    Debug,
    Trace,
}

/// One line of shoes' output, or the mark of a start.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct RecentLine {
    /// When it came in, in Unix milliseconds.
    pub at: i64,
    pub kind: RecentKind,
    /// `null` for what shoes wrote past its logger, like `Servers ready`, a
    /// panic or the error it exits with.
    #[schema(required = true)]
    pub level: Option<LineLevel>,
    /// Without the time, level and module its logger puts in front. Empty for
    /// a start.
    pub message: String,
}

/// The level and the message of a line from shoes' logger (logging.rs):
/// `[2026-12-15T16:47:27.432 ERROR shoes::tcp] message`.
fn logged(line: &str) -> Option<(LineLevel, &str)> {
    let (prefix, message) = line.strip_prefix('[')?.split_once("] ")?;
    let mut words = prefix.split(' ');
    let (time, level, _target) = (words.next()?, words.next()?, words.next()?);
    if words.next().is_some() || !time.starts_with(|c: char| c.is_ascii_digit()) {
        return None;
    }
    let level = match level {
        "ERROR" => LineLevel::Error,
        "WARN" => LineLevel::Warning,
        "INFO" => LineLevel::Info,
        "DEBUG" => LineLevel::Debug,
        "TRACE" => LineLevel::Trace,
        _ => return None,
    };
    Some((level, message))
}

/// The last lines, oldest first. A start is kept as `None`.
#[derive(Default)]
pub struct Ring {
    lines: VecDeque<(i64, Option<String>)>,
    bytes: usize,
}

impl Ring {
    pub fn line(&mut self, at: i64, line: &str) {
        self.push(at, Some(line.to_owned()));
    }

    pub fn started(&mut self, at: i64) {
        self.push(at, None);
    }

    fn push(&mut self, at: i64, line: Option<String>) {
        self.bytes += line.as_ref().map_or(0, String::len);
        self.lines.push_back((at, line));
        while self.lines.len() > MAX_LINES || self.bytes > MAX_BYTES {
            let Some((_, gone)) = self.lines.pop_front() else {
                break;
            };
            self.bytes -= gone.map_or(0, |l| l.len());
        }
    }

    /// The lines as shoes wrote them.
    pub fn raw(&self) -> Vec<String> {
        self.lines.iter().filter_map(|(_, l)| l.clone()).collect()
    }

    pub fn recent(&self) -> Vec<RecentLine> {
        let read = |(at, line): &(i64, Option<String>)| {
            let (kind, level, message) = match line.as_deref().map(|l| (l, logged(l))) {
                Some((_, Some((level, message)))) => (RecentKind::Line, Some(level), message),
                Some((line, None)) => (RecentKind::Line, None, line),
                None => (RecentKind::Started, None, ""),
            };
            RecentLine {
                at: *at,
                kind,
                level,
                message: message.to_owned(),
            }
        };
        self.lines.iter().map(read).collect()
    }
}

/// The last thing one run of shoes said on stderr. A panic is told in two
/// lines and followed by a hint or a backtrace, none of which is the last word.
#[derive(Default)]
pub struct LastWords {
    line: Option<String>,
    panic: Panic,
}

#[derive(Default, PartialEq)]
enum Panic {
    #[default]
    No,
    /// `thread 'main' panicked at src/x.rs:1:2:` came; what it says is next.
    Where,
    Told,
}

impl LastWords {
    pub fn note(&mut self, line: &str) {
        if line.starts_with("thread '") && line.contains(" panicked at ") {
            self.line = Some(line.to_owned());
            self.panic = Panic::Where;
            return;
        }
        if line.trim().is_empty() {
            return;
        }
        let after_panic = line.starts_with(char::is_whitespace)
            || line.starts_with("note: ")
            || line.starts_with("stack backtrace:");
        match (&self.panic, &mut self.line) {
            (Panic::Where, Some(place)) => {
                place.push(' ');
                place.push_str(line);
                self.panic = Panic::Told;
            }
            (Panic::Told, _) if after_panic => {}
            _ => {
                self.line = Some(line.to_owned());
                self.panic = Panic::No;
            }
        }
    }

    pub fn take(&mut self) -> Option<String> {
        std::mem::take(self).line
    }
}

/// The last time shoes stopped by itself after it had been running. A stop
/// the hub asked for isn't one, nor is a failed start.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct LastExit {
    /// When, in Unix seconds.
    pub at: i64,
    /// The exit code; `null` when a signal ended it.
    #[schema(required = true)]
    pub code: Option<i32>,
    /// The signal that ended it. 9 comes from outside, often from a system
    /// that ran out of memory.
    #[schema(required = true)]
    pub signal: Option<i32>,
    /// What shoes said about it. `null` when it ended without an error or was
    /// told to, since its last line is then about something else.
    #[schema(required = true)]
    pub message: Option<String>,
    /// How many such stops there were in the last 24 hours, up to now.
    pub last_day: usize,
}

#[derive(Default)]
pub struct Stops {
    times: VecDeque<i64>,
    last: Option<LastExit>,
}

impl Stops {
    pub fn note(&mut self, at: i64, code: Option<i32>, signal: Option<i32>, words: Option<String>) {
        const TOLD: [Signal; 5] = [
            Signal::SIGKILL,
            Signal::SIGTERM,
            Signal::SIGINT,
            Signal::SIGHUP,
            Signal::SIGQUIT,
        ];
        let told = signal.is_some_and(|s| TOLD.iter().any(|t| *t as i32 == s));
        self.times.retain(|t| at - t < DAY);
        self.times.push_back(at);
        self.last = Some(LastExit {
            at,
            code,
            signal,
            message: words
                .filter(|_| code != Some(0) && !told)
                .map(|w| w.chars().take(MAX_MESSAGE).collect()),
            last_day: 0,
        });
    }

    pub fn last(&self, now: i64) -> Option<LastExit> {
        let last_day = self.times.iter().filter(|t| now - **t < DAY).count();
        self.last.clone().map(|l| LastExit { last_day, ..l })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_are_read_as_shoes_logs_them() {
        let mut ring = Ring::default();
        ring.started(1);
        for line in [
            "Servers ready",
            "[2026-12-15T16:47:27.432 ERROR shoes::tcp::tcp_server] 1.2.3.4:5 finished [x] with",
            "[2026-12-15T16:47:27.432 WARN shoes] w",
            "[2026-12-15T16:47:27.432 NOTE shoes] n",
            "[a list] b",
        ] {
            ring.line(2, line);
        }
        let read = ring.recent();
        assert_eq!((read[0].kind, read[0].at), (RecentKind::Started, 1));
        let lines: Vec<_> = read[1..]
            .iter()
            .map(|l| (l.level, l.message.as_str()))
            .collect();
        assert_eq!(
            lines,
            [
                (None, "Servers ready"),
                (Some(LineLevel::Error), "1.2.3.4:5 finished [x] with"),
                (Some(LineLevel::Warning), "w"),
                (None, "[2026-12-15T16:47:27.432 NOTE shoes] n"),
                (None, "[a list] b"),
            ]
        );
        assert_eq!(ring.raw().len(), 5);
    }

    #[test]
    fn the_ring_is_bounded_in_lines_and_bytes() {
        let mut ring = Ring::default();
        for n in 0..MAX_LINES + 5 {
            ring.line(0, &n.to_string());
        }
        assert_eq!(ring.raw().len(), MAX_LINES);
        assert_eq!(ring.raw()[0], "5");
        let long = "x".repeat(MAX_BYTES / 4);
        for _ in 0..6 {
            ring.line(0, &long);
        }
        assert_eq!(ring.raw().len(), 4);
        assert_eq!(ring.bytes, MAX_BYTES);
    }

    fn last_of(lines: &[&str]) -> Option<String> {
        let mut words = LastWords::default();
        lines.iter().for_each(|l| words.note(l));
        words.take()
    }

    #[test]
    fn a_panic_is_the_last_word_not_the_hint_after_it() {
        let place = "thread 'main' (4242) panicked at src/a.rs:1:2:";
        let told = format!("{place} it broke");
        let hint = "note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace";
        assert_eq!(
            last_of(&["before", "", place, "it broke", hint]),
            Some(told.clone())
        );
        let trace = ["stack backtrace:", "   0: std::panicking", "", hint];
        let lines = [&[place, "it broke"][..], &trace].concat();
        assert_eq!(last_of(&lines), Some(told));
        // shoes went on after it.
        assert_eq!(
            last_of(&[place, "it broke", hint, "shoes: no"]),
            Some("shoes: no".into())
        );
        assert_eq!(last_of(&[]), None);
    }

    #[test]
    fn a_stop_is_told_with_what_explains_it() {
        let mut stops = Stops::default();
        assert_eq!(stops.last(0), None);
        let said = || Some("words".to_owned());
        for (code, signal, message) in [
            (Some(1), None, said()),
            (None, Some(6), said()),
            (None, Some(9), None),
            (None, Some(15), None),
            (Some(0), None, None),
        ] {
            stops.note(100, code, signal, said());
            let last = stops.last(100).unwrap();
            assert_eq!(
                (last.code, last.signal, last.message),
                (code, signal, message)
            );
        }
    }

    #[test]
    fn stops_are_counted_for_a_day() {
        let mut stops = Stops::default();
        for at in [0, 10, DAY] {
            stops.note(at, Some(1), None, None);
        }
        let last = |now| stops.last(now).map(|l| (l.at, l.last_day));
        assert_eq!(last(DAY), Some((DAY, 2)));
        assert_eq!(last(DAY + 10), Some((DAY, 1)));
        assert_eq!(last(2 * DAY), Some((DAY, 0)));
    }
}
