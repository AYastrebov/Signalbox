import type {
  TrafficFrame,
  MemoryFrame,
  ConnectionsResponse,
  LogFrame,
  LogEntry,
  LogLevel,
} from '../types/api'
import { underListeners } from '../utils/user-listeners'
import { parseLogFrame } from '../utils/logs'
import { useStream, type StreamDef } from './useStream'

/** Seconds of traffic history kept for the dashboard chart. */
export const TRAFFIC_HISTORY = 120
/** Log lines kept in memory. shoes sends no backlog: only lines after subscribe (useRecentLogs has the hub's). */
export const LOG_HISTORY = 1000

export interface TrafficState {
  latest: TrafficFrame | null
  /** Oldest first, one sample per second. */
  history: TrafficFrame[]
}

const trafficDef: StreamDef<TrafficFrame, TrafficState> = {
  key: 'traffic',
  path: '/traffic',
  initial: () => ({ latest: null, history: [] }),
  reduce: (s, frame) =>
    // Before shoes' 1 s sampler has run, the first frame on a socket is all
    // zeros, not a measurement; plotting it draws a false dip. useStream
    // resets state when a socket opens, so `latest === null` marks exactly
    // that first frame.
    s.latest === null && frame.up === 0 && frame.down === 0
      ? { latest: frame, history: [] }
      : { latest: frame, history: [...s.history, frame].slice(-TRAFFIC_HISTORY) },
}

const memoryDef: StreamDef<MemoryFrame, MemoryFrame | null> = {
  key: 'memory',
  path: '/memory',
  initial: () => null,
  // A new subscription can report 0 before shoes' first RSS sample.
  reduce: (s, frame) => (frame.inuse === 0 ? s : frame),
}

const connectionsDef: StreamDef<ConnectionsResponse, ConnectionsResponse | null> = {
  key: 'connections',
  path: '/connections?interval=1000',
  initial: () => null,
  reduce: (_s, frame) => ({ ...frame, connections: underListeners(frame.connections ?? []) }),
}

// One counter for every log channel and reconnect: a line's seq never repeats,
// so views can key rows by it and remember "everything up to seq N" (Clear,
// the unseen count) across a reconnect that resets the buffer.
let logSeq = 0

function logsDef(level: Exclude<LogLevel, 'silent'>): StreamDef<LogFrame, LogEntry[]> {
  return {
    key: `logs:${level}`,
    path: `/logs?level=${level}&format=structured`,
    initial: () => [],
    reduce: (s, frame) => {
      const next = s.length >= LOG_HISTORY ? s.slice(s.length - LOG_HISTORY + 1) : s.slice()
      next.push(parseLogFrame(frame, ++logSeq))
      return next
    },
  }
}

/** Per-second up/down rates and lifetime totals, plus a rolling history. */
export const useTraffic = () => useStream(trafficDef)
/** Process RSS, once a second. */
export const useMemory = () => useStream(memoryDef)
/** Full connection table, re-sent every second. */
export const useConnections = () => useStream(connectionsDef)
/** Live log lines at or above `level`, from the moment of subscribing. */
export const useLogs = (level: Exclude<LogLevel, 'silent'> = 'info') => useStream(logsDef(level))
