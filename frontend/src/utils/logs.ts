import type { LogEntry, LogFrame } from '../types/api'

// shoes' structured log frames (`/logs?format=structured`) carry the time and
// level separately; `message` is the record text as written, with no target
// or category prefix.
export function parseLogFrame(frame: LogFrame, seq: number): LogEntry {
  return { seq, level: frame.level, time: frame.time, message: frame.message }
}
