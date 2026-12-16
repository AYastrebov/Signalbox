// Which rule group a running rule comes from (specs/37-exits-and-routing.md, "Tracing a rule to its
// group"). The controller's rules carry the listener and the layer, not the group. shoes puts a
// group's rules in place of its name, one for one and in order (`ConfigSelection::replace`,
// src/config/types/selection.rs), so the panel writes a listener's rules out the same way and
// compares the two lists. Nothing here guesses: lists that differ in length or in a target name no
// group. The fixture in __tests__ is what shoes answered for a config with every case.
import { apiGroup, isPlainDirect, isPool, readChains, type GroupMember } from '../forms/group-members'
import { ALLOW_ALL, BLOCK_ALL } from '../forms/route-modes'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])
const pick = (o: Obj, ...keys: string[]) => keys.map((k) => o[k]).find((v) => v !== undefined && v !== null)

/** A rule's place in its group, counted from 1. */
export interface Origin {
  group: string
  n: number
}

/** A rule as the config writes it, with what the controller would say of it. */
export interface WrittenRule {
  /** The condition, as in a rule's payload. */
  criteria: string
  /** Where it sends what matches, in the controller's words. A server without a name is UNNAMED. */
  target: string
  /** Null for a rule written where it's used. */
  origin: Origin | null
}

/** A server without a name in a target: the controller numbers it (`client-5-2`). */
export const UNNAMED = '\u0000'

const BUILT_IN: Record<string, Obj> = { [ALLOW_ALL]: { action: 'allow' }, [BLOCK_ALL]: { action: 'block' } }
/** shoes' own rule groups, which have no entry to lead to. */
export const isBuiltIn = (group: string) => Object.hasOwn(BUILT_IN, group)

/** A hop as the controller names it (`hop_target`, control/catalog.rs). */
function hopName(hop: unknown): string {
  if (typeof hop === 'string') return apiGroup(hop)
  if (isPool(hop)) return `pool[${asList(hop.pool).map(hopName).join(' | ')}]`
  if (!isObj(hop) || 'chain' in hop) return UNNAMED
  if (typeof hop.name === 'string') return hop.name
  return isPlainDirect(hop) ? 'DIRECT' : UNNAMED
}
const chainName = (m: GroupMember) => (m.hops.length === 1 ? hopName(m.hops[0]) : `chain[${m.hops.map(hopName).join(' -> ')}]`)

/** Where a rule sends its traffic, as the controller names it (`rule_target`, control/catalog.rs). */
export function ruleTarget(rule: Obj): string {
  if (rule.action === 'block') return 'REJECT'
  const chains = readChains(pick(rule, 'client_chains', 'client_chain'), '').map(chainName)
  // The old spelling: each item an alternative of its own.
  const old = asList(pick(rule, 'client_proxies', 'client_proxy')).map(hopName)
  const all = chains.length ? chains : old
  if (!all.length) return 'DIRECT'
  return all.length === 1 ? all[0] : `routes[${all.join(' | ')}]`
}

/** A condition in the one form shoes prints: a list of any as `any`, addresses as `masks`. */
function expression(v: unknown): unknown {
  if (typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string'))) return { masks: v }
  if (Array.isArray(v)) return { any: v.map(expression) }
  if (!isObj(v)) return v
  return Object.fromEntries(
    Object.entries(v).map(([key, value]) => {
      if ((key === 'all' || key === 'any') && Array.isArray(value)) return [key, value.map(expression)]
      if (key === 'not') return [key, expression(value)]
      return [key, key === 'network' || key === 'protocol' ? asList(value) : value]
    }),
  )
}

/** A rule's condition as shoes prints it (`Expression`, rules/mod.rs), as JSON. */
export function ruleExpression(rule: Obj): string {
  const masks = pick(rule, 'masks', 'mask', 'conditions')
  if (masks !== undefined) return JSON.stringify(expression(masks))
  // A rule-set file written flat in the rule, beside the action.
  const source = Object.fromEntries(Object.entries(rule).filter(([k]) => !/^(action|override_address|client_(proxy|proxies|chain|chains))$/.test(k)))
  return Object.keys(source).length ? JSON.stringify(source) : 'match all'
}

const written = (rule: Obj, origin: Origin | null): WrittenRule => ({ criteria: ruleExpression(rule), target: ruleTarget(rule), origin })

/** A rule group's rules, in order. */
export function groupRules(group: string, entry: Obj): WrittenRule[] {
  return asList(pick(entry, 'rules', 'rule'))
    .filter(isObj)
    .map((rule, i) => written(rule, { group, n: i + 1 }))
}

/** `rules` as shoes runs them, each group's in place of its name. Null when it names a group `groups` doesn't have. */
export function writeOut(rules: unknown, groups: ReadonlyMap<string, Obj>): WrittenRule[] | null {
  const out: WrittenRule[] = []
  for (const item of asList(rules)) {
    if (isObj(item)) out.push(written(item, null))
    else if (typeof item !== 'string') return null
    else if (isBuiltIn(item)) out.push(written(BUILT_IN[item], { group: item, n: 1 }))
    else {
      const entry = groups.get(item)
      if (!entry) return null
      out.push(...groupRules(item, entry))
    }
  }
  return out
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Whether a rule's target as written is the one that runs. */
const sameTarget = (asWritten: string, live: string) =>
  asWritten === live || (asWritten.includes(UNNAMED) && new RegExp(`^${asWritten.split(UNNAMED).map(escaped).join('client-\\d+-\\d+')}$`).test(live))

/**
 * Each running rule's group and its number there, from the list as written. Null when the two
 * disagree: an apply under way, or a file changed by hand.
 */
export function traceRules(targets: readonly string[], rules: readonly WrittenRule[] | null): (Origin | null)[] | null {
  if (!rules || rules.length !== targets.length || !rules.every((r, i) => sameTarget(r.target, targets[i]))) return null
  return rules.map((r) => r.origin)
}

/** A layer of a listener: its place (`root/tls/<name>`), and the rules it has of its own, if any. */
export interface Layer {
  scope: string
  rules: unknown
  /** The path and the name a WebSocket target answers to. */
  path?: string
}

/** What a listener with no rules gets (server.rs, `direct_allow_rule`). */
const DEFAULT_RULES: Obj[] = [{ masks: '0.0.0.0/0', action: 'allow' }]

/** Every layer of a listener that can have rules, as shoes walks them (control/rules.rs, `project_protocol`). */
export function layersOf(entry: Obj): Layer[] {
  const protocol = isObj(entry.protocol) ? entry.protocol : {}
  const root = protocol.type === 'wireguard' ? 'wireguard' : 'root'
  const own = pick(entry, 'rules', 'rule')
  const out: Layer[] = [{ scope: root, rules: asList(own).length ? own : DEFAULT_RULES }]
  const target = (t: unknown, scope: string, path?: string) => {
    if (!isObj(t)) return
    out.push({ scope, rules: pick(t, 'override_rules', 'override_rule'), ...(path !== undefined ? { path } : {}) })
    walk(t.protocol, scope)
  }
  const targets = (v: unknown, scope: string) => {
    if (isObj(v)) for (const [name, t] of Object.entries(v)) target(t, `${scope}/${name}`)
  }
  function walk(p: unknown, scope: string) {
    if (!isObj(p)) return
    if (p.type === 'tls') {
      targets(pick(p, 'tls_targets', 'sni_targets', 'targets'), `${scope}/tls`)
      target(pick(p, 'default_tls_target', 'default_target'), `${scope}/tls/default`)
      targets(p.shadowtls_targets, `${scope}/shadowtls`)
      targets(p.reality_targets, `${scope}/reality`)
    } else if (p.type === 'websocket' || p.type === 'ws') {
      asList(pick(p, 'targets', 'target')).forEach((t, i) => target(t, `${scope}/websocket/${i}`, isObj(t) && typeof t.matching_path === 'string' ? t.matching_path : undefined))
    } else if (p.type === 'sudoku_mask') walk(p.protocol, `${scope}/sudoku_mask`)
    else if (p.type === 'xhttp' || p.type === 'splithttp') walk(p.protocol, `${scope}/xhttp`)
  }
  walk(protocol, root)
  return out
}

/** The rules a layer runs: its own, or those of the nearest layer above that has some. */
export function rulesAt(layers: readonly Layer[], scope: string): unknown {
  const own = layers.filter((l) => (l.scope === scope || scope.startsWith(`${l.scope}/`)) && asList(l.rules).length)
  return own.sort((a, b) => b.scope.length - a.scope.length)[0]?.rules
}
