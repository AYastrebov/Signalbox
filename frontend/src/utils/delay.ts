import type { DelaySample, Proxy } from '../types/api'
import type { ManualResult } from '../composables/useProxies'

export type DelayState =
  | { kind: 'ok'; delay: number; band: 'fast' | 'medium' | 'slow' }
  | { kind: 'timeout' }
  | { kind: 'failed' }
  | { kind: 'unprobed' }

/** Colour bands for a delay; the number is always shown too. */
export function band(ms: number): 'fast' | 'medium' | 'slow' {
  return ms < 150 ? 'fast' : ms < 400 ? 'medium' : 'slow'
}

/**
 * What to show for a proxy's latency. A manual test result wins while it is
 * the newest thing known (it tells timeout from failure). Once history has a
 * newer sample (an automatic URL-test probe), that wins: shoes records a
 * failed probe as delay 0 without saying why, shown as "timeout".
 */
export function delayState(proxy: Proxy | undefined, manual?: ManualResult): DelayState {
  const newest = proxy?.history.at(-1)?.time ?? ''
  const result = manual && manual.seen === newest ? manual.result : undefined
  if (result) {
    if (result.kind === 'ok') return { kind: 'ok', delay: result.delay, band: band(result.delay) }
    return result.kind === 'timeout' ? { kind: 'timeout' } : { kind: 'failed' }
  }
  const last = proxy?.history.at(-1)
  if (!last) return { kind: 'unprobed' }
  if (last.delay <= 0) return { kind: 'timeout' }
  return { kind: 'ok', delay: last.delay, band: band(last.delay) }
}

/**
 * The latency of something the controller knows by several names: an exit of one server is the group
 * and the server, and a test of either says the same. The newest sample counts.
 */
export function newestDelay(names: readonly (string | null | undefined)[], proxies: Record<string, Proxy> | null, results: ReadonlyMap<string, ManualResult>): { state: DelayState; history: DelaySample[] } {
  let best: { state: DelayState; history: DelaySample[]; time: string } = { state: { kind: 'unprobed' }, history: [], time: '' }
  for (const name of names) {
    if (!name) continue
    const p = proxies?.[name]
    const state = delayState(p, results.get(name))
    const time = p?.history.at(-1)?.time ?? ''
    if (state.kind !== 'unprobed' && (best.state.kind === 'unprobed' || time > best.time)) best = { state, history: p?.history ?? [], time }
  }
  return best
}
