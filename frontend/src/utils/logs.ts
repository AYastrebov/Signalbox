import type { LogEntry, LogFrame, LogLevel } from '../types/api'
import type { RecentLine } from '../types/hub'

export type StreamLevel = Exclude<LogLevel, 'silent'>

/** Most severe first, as shoes ranks them: a subscription gets its level and everything above. */
export const LOG_LEVELS: readonly StreamLevel[] = ['error', 'warning', 'info', 'debug', 'trace']

/** Those a released shoes has messages of: `debug` and `trace` are compiled out. */
export const RELEASED_LEVELS: readonly StreamLevel[] = ['error', 'warning', 'info']

/** How long an open log stream may stay silent before the Logs view explains why. */
export const QUIET_AFTER_MS = 30_000

const RANK: Record<LogLevel, number> = { silent: -1, error: 0, warning: 1, info: 2, debug: 3, trace: 4 }

/**
 * True when `level` is below shoes' default log level. `/configs` reports the
 * default directive only: a target directive (`RUST_LOG=shoes=debug`) can
 * still let such lines through, so this means "probably", not "never".
 */
export function belowProcessLevel(level: StreamLevel, processLevel: LogLevel): boolean {
  return RANK[level] > RANK[processLevel]
}

/** The `RUST_LOG` spelling of a level: shoes' controller says `warning`, its env parser only takes `warn`. */
export function rustLogLevel(level: StreamLevel): string {
  return level === 'warning' ? 'warn' : level
}

export function isLogLevel(v: unknown): v is StreamLevel {
  return typeof v === 'string' && (LOG_LEVELS as readonly string[]).includes(v)
}

// shoes' structured log frames (`/logs?format=structured`) carry the time and
// level separately; `message` is the record text as written, with no target
// or category prefix.
export function parseLogFrame(frame: LogFrame, seq: number): LogEntry {
  return { seq, level: frame.level, time: frame.time, message: frame.message }
}

/** Case-insensitive search over the message and level; `needle` is already lowercased. */
export function matchesLog(e: LogEntry, needle: string): boolean {
  return !needle || e.message.toLowerCase().includes(needle) || !!e.level?.includes(needle)
}

/**
 * The hub's lines as the list shows them, at `level` and above. Those without a level (a panic,
 * `Servers ready`) and the marks of a start show at every level.
 */
export function recentEntries(lines: readonly RecentLine[], level: StreamLevel): LogEntry[] {
  return lines
    .map<LogEntry>((l, i) => ({
      // Before every live line, which count up from 1.
      seq: i - lines.length,
      level: l.level,
      time: new Date(l.at).toISOString(),
      message: l.message,
      ...(l.kind === 'started' ? { mark: 'started' as const } : {}),
    }))
    .filter((e) => !e.level || RANK[e.level] <= RANK[level])
}

/** How far the hub's clock reading may be from shoes' for the same line. */
const SAME_LINE_MS = 5_000

/** shoes' terminal output has `?` for every character that isn't printable ASCII. */
const asPrinted = (message: string) => [...message].map((c) => (c >= ' ' && c <= '~' ? c : '?')).join('')

/**
 * Where a line is among the hub's: the same text, nearest in time, or -1. The stream cuts a long
 * message and the hub doesn't, so `line` may be the beginning of it.
 */
export function findRecent(recent: readonly LogEntry[], line: LogEntry): number {
  const time = Date.parse(line.time)
  const printed = asPrinted(line.message)
  let found = -1
  let nearest = SAME_LINE_MS
  recent.forEach((e, i) => {
    const apart = Math.abs(Date.parse(e.time) - time)
    if (apart >= nearest || e.level !== line.level || e.mark !== line.mark) return
    if (e.message !== line.message && !(printed && e.message.startsWith(printed))) return
    found = i
    nearest = apart
  })
  return found
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

/**
 * The clock time of a log line. `iso` keeps shoes' UTC timestamp; the other
 * date formats show local wall time to the millisecond, because "3 s ago"
 * says nothing about the order of lines written in the same second.
 */
export function formatLogTime(iso: string, format: 'relative' | 'iso' | 'locale'): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  if (format === 'iso') return d.toISOString().slice(11, 23)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

export type LogSegment = { text: string; q?: string }

// IPv4 with an optional port, bracketed IPv6 with a port, or a dotted hostname
// with an optional port. Connections search matches addresses and hosts but
// not ports, so the link searches for the address alone.
const ADDRESS =
  /\[([0-9a-f:.]+)\]:\d{1,5}|(?<![\w.])(\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?(?!\.?\d)|\b((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9])(?::\d{1,5})?\b/gi

// Dotted words in log text that aren't hosts: file names and Rust paths.
const NOT_A_HOST = /\.(?:rs|ya?ml|json|toml|txt|log|pem|key|crt|sock|so|dll|exe)$/i

function isIPv4(s: string) {
  return s.split('.').every((p) => Number(p) <= 255)
}

/** Splits a message into text and address segments; addresses link to Connections. */
export function linkify(message: string): LogSegment[] {
  const out: LogSegment[] = []
  let last = 0
  for (const m of message.matchAll(ADDRESS)) {
    const [whole, v6, v4, host] = m
    const q = v6 ?? (v4 && isIPv4(v4) ? v4 : undefined) ?? (host && !NOT_A_HOST.test(host) && !/^\d/.test(host.split('.').pop()!) ? host.toLowerCase() : undefined)
    if (!q) continue
    const start = m.index!
    if (start > last) out.push({ text: message.slice(last, start) })
    out.push({ text: whole, q })
    last = start + whole.length
  }
  if (last < message.length) out.push({ text: message.slice(last) })
  return out
}

// shoes logs every TCP connection that ends in an I/O error at `error`
// (src/tcp/tcp_server.rs, `{addr} finished with error: {e:?}`), a client that
// hangs up without a clean close included. The error's Debug form names its
// kind: `Custom { kind: UnexpectedEof, … }`, `Os { …, kind: ConnectionReset, … }`
// or `Kind(BrokenPipe)`.
const CLIENT_CLOSE = /finished with error: .*(?:kind: |Kind\()(?:UnexpectedEof|ConnectionReset|ConnectionAborted|BrokenPipe)\b/

/** An `error` line that is only a client closing its connection uncleanly: routine, not a fault. */
export function isClientClose(e: LogEntry): boolean {
  return e.level === 'error' && CLIENT_CLOSE.test(e.message)
}
