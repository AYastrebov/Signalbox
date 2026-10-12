import type { LogEntry, LogFrame } from '../types/api'

// shoes formats every log payload as
//   `${category}[${tag}]: [${ts} ${LEVEL} ${target}] ${message}`
// (src/clash_api/logs.rs + src/logging.rs). There's no separate time field, so
// the timestamp is recovered from the payload.
const PAYLOAD_RE = /^(\w+)\[([^\]]*)\]: \[(\S+) +(\w+) +([^\]]+)\] ?([\s\S]*)$/

export function parseLogFrame(frame: LogFrame, seq: number): LogEntry {
  const m = PAYLOAD_RE.exec(frame.payload)
  if (!m) {
    return {
      seq,
      level: frame.type,
      category: 'runtime',
      tag: '',
      time: null,
      target: '',
      message: frame.payload,
      raw: frame.payload,
    }
  }
  const [, category, tag, time, , target, message] = m
  return { seq, level: frame.type, category, tag, time, target, message, raw: frame.payload }
}
