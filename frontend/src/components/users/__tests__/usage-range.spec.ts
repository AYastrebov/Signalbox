import { describe, expect, it } from 'vitest'
import { pointLabel, startLabel, USAGE_RANGES, usageSpan, type UsageRange } from '../usage-range'

const now = new Date(2026, 11, 8, 16, 45).getTime()
const at = (...d: [number, number, number, number?]) => Math.floor(new Date(...d).getTime() / 1000)
const end = (r: UsageRange, t = now) => {
  const { from, step, points } = usageSpan(r, t)
  return from + step * points
}

describe('usageSpan', () => {
  it('ends with the hour or the day', () => {
    expect(end('day')).toBe(at(2026, 11, 8, 17))
    expect(end('week')).toBe(at(2026, 11, 9))
    expect(end('month')).toBe(at(2026, 11, 9))
    expect(end('year')).toBe(at(2026, 11, 9))
    expect(end('day', new Date(2026, 11, 8, 23, 59, 59).getTime())).toBe(at(2026, 11, 9))
  })

  it('asks for what the hub answers', () => {
    for (const { step, points } of Object.values(USAGE_RANGES)) {
      // Hours are kept for a year, and 400 points are the most.
      expect(step % 3600).toBe(0)
      expect(step * points).toBeLessThanOrEqual(366 * 86400)
      expect(points).toBeLessThanOrEqual(400)
    }
  })
})

describe('labels', () => {
  const last = (r: UsageRange) => pointLabel(r, usageSpan(r, now).from, USAGE_RANGES[r].points - 1)
  it('say when a point was', () => {
    expect(last('day')).toMatch(/Dec 8.*4:00.*5:00/)
    expect(last('week')).toMatch(/Dec 8.*6:00.*Dec 9.*12:00/)
    expect(last('month')).toBe('Tue, Dec 8')
    expect(last('year')).toMatch(/Dec 2.*8, 2026/)
  })

  it('say when a period began', () => {
    expect(startLabel('day', usageSpan('day', now).from)).toBe('05:00 PM')
    expect(startLabel('month', usageSpan('month', now).from)).toBe('Nov 9')
    expect(startLabel('year', usageSpan('year', now).from)).toBe('Dec 10, 2025')
  })
})
