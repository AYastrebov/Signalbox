import { describe, it, expect } from 'vitest'
import { belowProcessLevel, formatLogTime, isClientClose, isLogLevel, linkify, matchesLog, parseLogFrame, rustLogLevel } from '../logs'
import type { LogEntry } from '../../types/api'

describe('parseLogFrame', () => {
  it('maps a structured shoes frame to an entry', () => {
    // Captured from shoes 0.3.6: /logs?level=debug&format=structured
    const e = parseLogFrame(
      {
        time: '2026-11-04T09:19:22.944666+00:00',
        level: 'error',
        message: '127.0.0.1:53874 finished with error: Os { code: 54, kind: ConnectionReset }',
        fields: [],
      },
      7,
    )
    expect(e).toEqual({
      seq: 7,
      level: 'error',
      time: '2026-11-04T09:19:22.944666+00:00',
      message: '127.0.0.1:53874 finished with error: Os { code: 54, kind: ConnectionReset }',
    })
  })
})

describe('mock log frames', () => {
  it('have the structured shape', async () => {
    const { generateLogFrame } = await import('../../mock/data')
    for (let i = 0; i < 20; i++) {
      const f = generateLogFrame()
      expect(Number.isNaN(Date.parse(f.time))).toBe(false)
      expect(['error', 'warning', 'info', 'debug']).toContain(f.level)
      expect(f.fields).toEqual([])
    }
  })
})

describe('linkify', () => {
  const links = (m: string) => linkify(m).filter((s) => s.q).map((s) => [s.text, s.q])

  it('links IPv4 with a port, searching for the address alone', () => {
    // Connections search matches addresses and hosts, not ports.
    expect(links('127.0.0.1:53874 finished with error: Os { code: 54 }')).toEqual([['127.0.0.1:53874', '127.0.0.1']])
  })

  it('links hosts and bracketed IPv6', () => {
    expect(links('192.0.2.1:5000 -> GitHub.com:443 via hk < proxy')).toEqual([
      ['192.0.2.1:5000', '192.0.2.1'],
      ['GitHub.com:443', 'github.com'],
    ])
    expect(links('[2001:db8::1]:443 closed')).toEqual([['[2001:db8::1]:443', '2001:db8::1']])
  })

  it('skips version numbers, file names and impossible addresses', () => {
    expect(links('shoes 0.3.6 loaded config.yaml and src/tcp/tcp_server.rs')).toEqual([])
    expect(links('bad 300.1.2.3 and 1.2.3.4.5')).toEqual([])
    expect(links('Clash API shutdown deadline exceeded')).toEqual([])
  })

  it('keeps every character of the message, in order', () => {
    const m = 'a 10.0.0.1:1 b example.org c'
    expect(linkify(m).map((s) => s.text).join('')).toBe(m)
  })
})

describe('log helpers', () => {
  const e = (message: string, level: LogEntry['level'] = 'info'): LogEntry => ({ seq: 1, level, time: '', message })

  it('matchesLog searches message and level, case-insensitively via a lowered needle', () => {
    expect(matchesLog(e('Probe TIMED out'), 'timed')).toBe(true)
    expect(matchesLog(e('x', 'warning'), 'warn')).toBe(true)
    expect(matchesLog(e('x'), 'y')).toBe(false)
    expect(matchesLog(e('x'), '')).toBe(true)
  })

  it('formatLogTime shows wall time to the millisecond, or UTC for the iso setting', () => {
    const t = '2026-11-04T09:19:22.944666+00:00'
    expect(formatLogTime(t, 'iso')).toBe('09:19:22.944')
    // Local wall time: derive hours and minutes from the runner's zone (an
    // offset like +05:30 moves the minutes too).
    const d = new Date(t)
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    expect(formatLogTime(t, 'relative')).toBe(`${hm}:22.944`)
    expect(formatLogTime('nope', 'relative')).toBe('nope')
  })

  it('belowProcessLevel: what shoes never emits at its own level', () => {
    expect(belowProcessLevel('info', 'error')).toBe(true)
    expect(belowProcessLevel('error', 'error')).toBe(false)
    expect(belowProcessLevel('debug', 'trace')).toBe(false)
    expect(belowProcessLevel('error', 'silent')).toBe(true)
  })

  it('rustLogLevel spells warning the way RUST_LOG parses it', () => {
    expect(rustLogLevel('warning')).toBe('warn')
    expect(rustLogLevel('debug')).toBe('debug')
  })

  it('isLogLevel accepts stream levels only', () => {
    expect(isLogLevel('warning')).toBe(true)
    expect(isLogLevel('silent')).toBe(false)
    expect(isLogLevel('warn')).toBe(false)
  })
})

// Lines as shoes 0.3.7 wrote them on the test VPS (src/tcp/tcp_server.rs).
describe('isClientClose', () => {
  const entry = (message: string, level: LogEntry['level'] = 'error'): LogEntry => ({ seq: 1, level, time: '', message })
  it('knows a client hanging up', () => {
    expect(isClientClose(entry('203.0.113.7:36678 finished with error: Custom { kind: UnexpectedEof, error: "peer closed connection without sending TLS close_notify" }'))).toBe(true)
    expect(isClientClose(entry('203.0.113.7:36734 finished with error: Os { code: 104, kind: ConnectionReset, message: "Connection reset by peer" }'))).toBe(true)
    expect(isClientClose(entry('203.0.113.7:1 finished with error: Kind(BrokenPipe)'))).toBe(true)
  })
  it('leaves real faults and other levels alone', () => {
    expect(isClientClose(entry('203.0.113.7:1 finished with error: Custom { kind: InvalidData, error: "bad handshake" }'))).toBe(false)
    expect(isClientClose(entry('dial failed: Os { code: 111, kind: ConnectionRefused }'))).toBe(false)
    expect(isClientClose(entry('203.0.113.7:1 finished with error: Kind(UnexpectedEof)', 'warning'))).toBe(false)
  })
})
