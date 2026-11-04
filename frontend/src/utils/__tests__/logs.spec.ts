import { describe, it, expect } from 'vitest'
import { parseLogFrame } from '../logs'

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
