import type { Connection } from '../types/api'
import type { Rate } from './rates'

/** Live load on a proxy or rule: open connections and their combined rate. */
export interface Load {
  count: number
  /** Bytes per second, up + down; unknown rates count as 0. */
  rate: number
}

function rateOf(c: Connection, rates: ReadonlyMap<string, Rate>): number {
  const r = rates.get(c.id)
  return (r?.upRate ?? 0) + (r?.downRate ?? 0)
}

function bump(map: Map<string, Load>, key: string, rate: number) {
  const l = map.get(key)
  if (l) {
    l.count++
    l.rate += rate
  } else map.set(key, { count: 1, rate })
}

/**
 * Load per proxy name, counting a connection once for every name in its
 * chain: its exit and each group it went through. shoes has no per-outbound
 * counters, so this covers open connections only.
 */
export function loadByProxy(connections: readonly Connection[], rates: ReadonlyMap<string, Rate>): Map<string, Load> {
  const out = new Map<string, Load>()
  for (const c of connections) {
    const rate = rateOf(c, rates)
    for (const name of new Set(c.chains)) bump(out, name, rate)
  }
  return out
}

/**
 * How a group's traffic splits across its members. `chains` is exit-first,
 * so the member a group picked is the element just before it.
 */
export function memberLoad(
  connections: readonly Connection[],
  rates: ReadonlyMap<string, Rate>,
  group: string,
): Map<string, Load> {
  const out = new Map<string, Load>()
  for (const c of connections) {
    const i = c.chains.indexOf(group)
    if (i <= 0) continue
    bump(out, c.chains[i - 1], rateOf(c, rates))
  }
  return out
}

/** Load per rule, keyed by the full `rulePayload` (`<inbound> (<scope>): <criteria>`). */
export function loadByRule(connections: readonly Connection[], rates: ReadonlyMap<string, Rate>): Map<string, Load> {
  const out = new Map<string, Load>()
  for (const c of connections) if (c.rulePayload) bump(out, c.rulePayload, rateOf(c, rates))
  return out
}

/** Load per listener. */
export function loadByListener(connections: readonly Connection[], rates: ReadonlyMap<string, Rate>): Map<string, Load> {
  const out = new Map<string, Load>()
  for (const c of connections) bump(out, c.metadata.inboundName, rateOf(c, rates))
  return out
}

/** Several loads as one; undefined when there's none. */
export function sumLoads(loads: readonly (Load | undefined)[]): Load | undefined {
  const some = loads.filter((l): l is Load => !!l)
  return some.length ? some.reduce((a, b) => ({ count: a.count + b.count, rate: a.rate + b.rate })) : undefined
}
