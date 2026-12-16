// How a listener's `rules` read as one choice: everything direct, blocked, through a rule group, an
// exit or a chain of exits, or rules of its own. RouteChoice edits by it and the Routing page says it.
import { isObj } from './field-shape'

type Obj = Record<string, unknown>

export type RulesMode = 'direct' | 'block' | 'group' | 'exit' | 'chain' | 'custom'

/** shoes' built-in rule groups (src/rule_set/mod.rs at v0.3.7). */
export const ALLOW_ALL = 'allow-all-direct'
export const BLOCK_ALL = 'block-all'

/** shoes' match-all mask: its default rule matches every destination, hostnames included (rules/compile.rs, "universal"). */
const MATCH_ALL = '0.0.0.0/0'

/** Everything through one exit (a client group by name): `rules` as one match-all allow rule. */
export function routeThroughExit(name: string): Obj[] {
  return [{ masks: MATCH_ALL, action: 'allow', client_chain: name }]
}

/**
 * Everything through a chain of exits, hop by hop: each hop a group name or `{ pool: [names] }`.
 * A list under `client_chain` is one chain of hops (ClientChain's visit_seq,
 * src/config/types/rules.rs; NoneOrSome tries one chain first).
 */
export function routeThroughChain(hops: unknown[]): Obj[] {
  return [{ masks: MATCH_ALL, action: 'allow', client_chain: hops }]
}

/** A hop the chain editor can show: a group name, or a pool of group names and nothing else. */
export const editableHop = (h: unknown) =>
  typeof h === 'string' || (isObj(h) && Object.keys(h).length === 1 && Array.isArray(h.pool) && h.pool.every((s) => typeof s === 'string'))

/**
 * The exit or chain a `rules` value routes through, when it is exactly one match-all rule
 * (`mask` or `masks`, action absent or allow) with a `client_chain` and no other key. A hop
 * holding an inline client, or any other shape, reads as null: the value stays custom.
 */
export function routeThrough(v: unknown): { mode: 'exit'; name: string } | { mode: 'chain'; hops: unknown[] } | null {
  if (!Array.isArray(v) || v.length !== 1 || !isObj(v[0])) return null
  const rule = v[0]
  const keys = Object.keys(rule)
  const masks = keys.filter((k) => k === 'mask' || k === 'masks' || k === 'conditions')
  if (masks.length !== 1 || rule[masks[0]] !== MATCH_ALL) return null
  if ('action' in rule && rule.action !== 'allow') return null
  if (!keys.every((k) => k === masks[0] || k === 'action' || k === 'client_chain')) return null
  const chain = rule.client_chain
  if (typeof chain === 'string') return { mode: 'exit', name: chain }
  if (Array.isArray(chain) && chain.every(editableHop)) return { mode: 'chain', hops: chain }
  return null
}

/** One name written as `x` or `[x]`, else null. */
function single(v: unknown): string | null {
  if (typeof v === 'string') return v
  if (Array.isArray(v) && v.length === 1 && typeof v[0] === 'string') return v[0]
  return null
}

/**
 * How a listener's `rules` read: no key (or allow-all-direct) is direct; one group name is that
 * group; one match-all rule through a client group, or a chain of them, is that exit or chain.
 */
export function rulesMode(v: unknown, groups: string[]): RulesMode {
  if (v === undefined || v === null) return 'direct'
  const through = routeThrough(v)
  if (through) return through.mode
  const name = single(v)
  if (name === ALLOW_ALL) return 'direct'
  if (name === BLOCK_ALL) return 'block'
  if (name !== null && groups.includes(name)) return 'group'
  return 'custom'
}
