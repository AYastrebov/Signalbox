/**
 * Per-connection byte rates from successive /connections snapshots. shoes
 * sends cumulative `upload`/`download` per connection; a rate is the change
 * between two frames divided by the time between them. Shared by the
 * Connections view (spec 18) and the route-flow dashboard (spec 17).
 */

export interface ByteCounters {
  id: string
  upload: number
  download: number
}

export interface Rate {
  /** Bytes per second, or null on the first frame a connection appears in. */
  upRate: number | null
  downRate: number | null
}

export interface RateSample {
  /** Monotonic time of the frame, in ms. */
  at: number
  counters: Map<string, { upload: number; download: number }>
}

export interface RateResult {
  rates: Map<string, Rate>
  sample: RateSample
}

const UNKNOWN: Rate = { upRate: null, downRate: null }

/**
 * Fold one frame into rates. `prev` is the sample from the previous frame
 * (null at the start or after a reconnect). Connections missing from the new
 * frame drop out of the sample, so memory follows the open set.
 */
export function deriveRates(prev: RateSample | null, connections: readonly ByteCounters[], at: number): RateResult {
  const counters = new Map<string, { upload: number; download: number }>()
  const rates = new Map<string, Rate>()
  const dt = prev ? (at - prev.at) / 1000 : 0

  for (const c of connections) {
    counters.set(c.id, { upload: c.upload, download: c.download })
    const before = prev?.counters.get(c.id)
    if (!before || dt <= 0) {
      rates.set(c.id, UNKNOWN)
      continue
    }
    // Counters only grow; clamp in case a frame is reordered or reset.
    rates.set(c.id, {
      upRate: Math.max(0, c.upload - before.upload) / dt,
      downRate: Math.max(0, c.download - before.download) / dt,
    })
  }
  return { rates, sample: { at, counters } }
}

/** Sum of known rates, for headers and totals. Unknown rates count as 0. */
export function sumRates(rates: Iterable<Rate>): { up: number; down: number } {
  let up = 0
  let down = 0
  for (const r of rates) {
    up += r.upRate ?? 0
    down += r.downRate ?? 0
  }
  return { up, down }
}
