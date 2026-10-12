import { describe, it, expect } from 'vitest'
import { parseLogFrame } from '../logs'

describe('parseLogFrame', () => {
  it('splits a shoes payload into its parts', () => {
    const e = parseLogFrame(
      {
        type: 'info',
        payload: 'inbound[]: [2026-10-12T14:52:01.123 INFO shoes::tcp::tcp_server] accepted 192.168.1.20:51344',
      },
      7,
    )
    expect(e).toMatchObject({
      seq: 7,
      level: 'info',
      category: 'inbound',
      tag: '',
      time: '2026-10-12T14:52:01.123',
      target: 'shoes::tcp::tcp_server',
      message: 'accepted 192.168.1.20:51344',
    })
  })

  it('keeps the runtime tag', () => {
    const e = parseLogFrame(
      { type: 'warning', payload: 'runtime[shoes::main]: [2026-10-12T14:52:02.004 WARN shoes::main] config reloaded' },
      1,
    )
    expect(e.category).toBe('runtime')
    expect(e.tag).toBe('shoes::main')
    expect(e.message).toBe('config reloaded')
  })

  it('falls back to the raw payload when the format is unknown', () => {
    const e = parseLogFrame({ type: 'error', payload: 'something odd' }, 2)
    expect(e.message).toBe('something odd')
    expect(e.time).toBeNull()
  })
})

describe('mock log backlog', () => {
  it('produces payloads the parser understands', async () => {
    const { mockLogBacklog } = await import('../../mock/data')
    const entries = mockLogBacklog().map((f, i) => parseLogFrame(f, i))
    expect(entries.length).toBeGreaterThan(0)
    for (const e of entries) {
      expect(e.time).not.toBeNull()
      expect(e.raw).toMatch(/^\w+\[[^\]]*\]: \[/)
    }
  })
})
