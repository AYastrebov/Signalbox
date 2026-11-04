import { describe, expect, it } from 'vitest'
import { deriveRates, sumRates } from '../rates'

const c = (id: string, upload: number, download: number) => ({ id, upload, download })

describe('deriveRates', () => {
  it('reports unknown rates on the first frame', () => {
    const { rates } = deriveRates(null, [c('a', 100, 1000)], 0)
    expect(rates.get('a')).toEqual({ upRate: null, downRate: null })
  })

  it('divides deltas by the time between frames', () => {
    const first = deriveRates(null, [c('a', 100, 1000)], 1000)
    const { rates } = deriveRates(first.sample, [c('a', 600, 3000)], 3000)
    expect(rates.get('a')).toEqual({ upRate: 250, downRate: 1000 })
  })

  it('treats a connection new to this frame as unknown, and drops closed ones', () => {
    const first = deriveRates(null, [c('a', 0, 0), c('gone', 5, 5)], 0)
    const second = deriveRates(first.sample, [c('a', 10, 10), c('new', 50, 50)], 1000)
    expect(second.rates.get('new')).toEqual({ upRate: null, downRate: null })
    expect(second.sample.counters.has('gone')).toBe(false)
    expect(second.rates.get('a')).toEqual({ upRate: 10, downRate: 10 })
  })

  it('clamps a counter that went backwards to zero', () => {
    const first = deriveRates(null, [c('a', 500, 500)], 0)
    const { rates } = deriveRates(first.sample, [c('a', 100, 900)], 1000)
    expect(rates.get('a')).toEqual({ upRate: 0, downRate: 400 })
  })

  it('reports unknown when no time passed', () => {
    const first = deriveRates(null, [c('a', 0, 0)], 1000)
    expect(deriveRates(first.sample, [c('a', 9, 9)], 1000).rates.get('a')?.upRate).toBeNull()
  })
})

describe('sumRates', () => {
  it('adds known rates and counts unknown as zero', () => {
    expect(
      sumRates([
        { upRate: 1, downRate: 10 },
        { upRate: null, downRate: null },
        { upRate: 2, downRate: 20 },
      ]),
    ).toEqual({ up: 3, down: 30 })
  })
})
