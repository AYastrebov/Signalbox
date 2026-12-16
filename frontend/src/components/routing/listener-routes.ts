// Where each listener's traffic goes (specs/37-exits-and-routing.md, "Stage 2: Routing"): the
// config's listeners joined with the rules shoes runs. The config names the routing and the groups,
// the controller says what runs. Either may be missing: direct mode has no config, and a stopped
// shoes no rules, and the list then shows what the other knows.
import { splitGuard } from '../../forms/guard'
import { routeThrough, rulesMode } from '../../forms/route-modes'
import { t } from '../../i18n'
import type { Rule } from '../../types/api'
import type { EntryRow } from '../../types/hub'
import { criteriaLabel } from '../../utils/rule-criteria'
import { isBuiltIn, layersOf, ruleTarget, rulesAt, traceRules, writeOut, type Layer, type Origin, type WrittenRule } from '../../utils/rule-origin'
import { liveListeners, ruleCriteria, scopeLabel, targetKind, targetLabel, type LiveListener, type LivePart } from '../../utils/rules'
import { controlNames, entriesByName, renderOrder, rowKey, useLabel } from '../listeners/listener-info'

type Obj = Record<string, unknown>
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])

/** One rule as the page shows it. */
export interface RouteRule {
  /** Its place in the list it's in, from 1. */
  n: number
  text: string
  /** As shoes prints it. */
  raw: string
  /** Where it sends what matches, in the controller's words (`targetLabel` says it in the page's). */
  target: string
  /** What its connections carry: its hits are theirs. None for a rule that doesn't run. */
  payloads: string[]
}

/** Rules next to each other that come from one group, or from none. */
export interface RouteRun {
  group: string | null
  rules: RouteRule[]
}

/** A listener's rules, or those of one of its targets that has its own (`name`). */
export interface RoutePart {
  scope: string
  name: string | null
  runs: RouteRun[]
}

export interface ListenerRoute {
  key: string
  label: string
  /** The controller's name for it; null where it doesn't run. */
  inbound: string | null
  /** The config's entry: null where only the controller has it. */
  row: EntryRow | null
  /** The routing in the form's words. */
  routing: string
  parts: RoutePart[]
  /** `off`: turned off in the panel. `stopped`: shoes runs, and not this. */
  state: 'running' | 'off' | 'stopped' | 'unknown'
  /** What runs isn't what the config says, so no group is named. */
  disagrees: boolean
}

export interface Routes {
  listeners: ListenerRoute[]
  /** For each rule group, what the connections of each of its rules carry, from every listener. */
  groupPayloads: ReadonlyMap<string, ReadonlyMap<number, string[]>>
  /** The groups whose hits can't all be told: a listener that has the group couldn't be traced. */
  untold: ReadonlySet<string>
}

/** Every rule group shoes reads, by name: what a listener's `rules` can name. */
export const policyGroups = (rows: EntryRow[]): Map<string, Obj> => entriesByName(rows, 'rule_group')

/** A way out as the routing: This server, Blocked, or "through" it. */
const way = (target: string) => (['direct', 'reject'].includes(targetKind(target)) ? targetLabel(target) : t('routing.listeners.through', { name: targetLabel(target) }))

/** Whether a rule takes everything: the routing then is where it leads. */
const takesAll = (criteria: string) => criteriaLabel(criteria) === t('rules.criteria.everything')

/** A `rules` value in the form's words (RouteChoice): `rule group main`, `through hk`, `3 rules of its own`. */
export function routingText(rules: unknown, groups: ReadonlyMap<string, Obj>): string {
  const { guard, rest } = splitGuard(rules)
  const mode = rulesMode(rest, [...groups.keys()])
  const through = routeThrough(rest)
  const out: string[] = []
  const only = mode === 'custom' ? asList(rest) : []
  const written = only.length === 1 && typeof only[0] !== 'string' ? writeOut(only, groups)![0] : null
  if (through) out.push(way(ruleTarget((rest as Obj[])[0])))
  else if (written && takesAll(written.criteria)) out.push(way(written.target))
  else if (mode === 'direct' || mode === 'block') out.push(way(mode === 'direct' ? 'DIRECT' : 'REJECT'))
  else {
    const items = asList(rest)
    const own = items.filter((x) => typeof x !== 'string').length
    if (own) out.push(t('routing.listeners.own', { n: own }, own))
    for (const name of new Set(items.filter((x) => typeof x === 'string'))) {
      out.push(isBuiltIn(name) ? routingText(name, groups) : t('routing.listeners.group', { name }))
    }
  }
  if (guard !== 'none') out.push(t(`routing.listeners.guard.${guard}`))
  return out.join(' · ')
}

/** The routing as the rules that run show it, where the config can't say. */
function liveText(part: LivePart | undefined): string {
  if (!part) return ''
  const n = part.rules.length
  const [{ rule }] = part.rules
  return n === 1 && takesAll(ruleCriteria(rule)) ? way(rule.proxy) : t('routing.listeners.rules', { n }, n)
}

function runsOf(rules: RouteRule[], origins: readonly (Origin | null)[] | null): RouteRun[] {
  const out: RouteRun[] = []
  let last: Origin | null = null
  rules.forEach((rule, i) => {
    const o = origins?.[i] ?? null
    const origin = o && !isBuiltIn(o.group) ? o : null
    const run = out.at(-1)
    const goesOn = origin ? last?.group === origin.group && origin.n === last.n + 1 : last === null
    if (run && goesOn) run.rules.push(rule)
    else out.push({ group: origin?.group ?? null, rules: [rule] })
    last = origin
  })
  return out
}

const asRule = (w: WrittenRule, i: number): RouteRule => ({ n: i + 1, text: criteriaLabel(w.criteria), raw: w.criteria, target: w.target, payloads: [] })
export const writtenRules = (rules: readonly WrittenRule[]): RouteRule[] => rules.map(asRule)

/** A part's name: the listener itself has none, and nor does its one target when that is all there is. */
const partName = (scope: string, layers: Layer[], first: boolean) => (first ? null : scopeLabel(scope, layers.find((l) => l.scope === scope)?.path) || null)

/** The listener's rules as the config writes them, for one that doesn't run. */
function writtenParts(layers: Layer[], groups: ReadonlyMap<string, Obj>): RoutePart[] {
  return layers.flatMap((l, i) => {
    const written = asList(l.rules).length ? writeOut(l.rules, groups) : null
    return written ? [{ scope: l.scope, name: partName(l.scope, layers, i === 0), runs: runsOf(writtenRules(written), written.map((w) => w.origin)) }] : []
  })
}

/**
 * Every listener with where its traffic goes: the config's in its order, then what only the
 * controller has. `rows` is null without a config, `rules` while the controller doesn't answer.
 */
export function listenerRoutes(rows: EntryRow[] | null, rules: readonly Rule[] | null): Routes {
  const groups = policyGroups(rows ?? [])
  const live = new Map<string, LiveListener>(liveListeners(rules ?? []).map((l) => [l.inbound, l]))
  const groupPayloads = new Map<string, Map<number, string[]>>()
  const untold = new Set<string>()
  const listeners: ListenerRoute[] = []

  const add = (row: EntryRow | null, running: LiveListener | undefined) => {
    const layers = row?.entry ? layersOf(row.entry) : []
    let disagrees = false
    const parts = running?.parts.map((p, i): RoutePart => {
      const written = rulesAt(layers, p.scope)
      const origins = row?.entry ? traceRules(p.rules.map((r) => r.rule.proxy), writeOut(written, groups)) : null
      if (row && !origins) {
        disagrees = true
        for (const name of asList(written)) if (typeof name === 'string') untold.add(name)
      }
      origins?.forEach((o, at) => {
        if (!o) return
        const of = groupPayloads.get(o.group) ?? new Map<number, string[]>()
        groupPayloads.set(o.group, of.set(o.n, [...(of.get(o.n) ?? []), ...p.rules[at].payloads]))
      })
      const list = p.rules.map((r, at): RouteRule => ({ n: at + 1, text: ruleCriteria(r.rule), raw: r.rule.payload, target: r.rule.proxy, payloads: r.payloads }))
      return { scope: p.scope, name: partName(p.scope, layers, i === 0), runs: runsOf(list, origins) }
    })
    const off = row?.source === 'panel' && row.enabled === false
    listeners.push({
      key: row ? rowKey(row) : `live:${running!.inbound}`,
      label: row ? useLabel(row) : running!.inbound,
      inbound: running?.inbound ?? null,
      row,
      routing: row?.entry && !disagrees ? routingText(rulesAt(layers, running?.parts[0]?.scope ?? layers[0].scope), groups) : liveText(running?.parts[0]),
      parts: parts ?? writtenParts(layers, groups),
      state: off ? 'off' : running ? 'running' : rules ? 'stopped' : 'unknown',
      disagrees,
    })
  }

  const names = controlNames(rows ?? [])
  for (const row of renderOrder(rows ?? [])) {
    if (row.kind !== 'server' && row.kind !== 'tun') continue
    const name = names.get(rowKey(row))
    const running = row.source === 'panel' && row.enabled === false ? undefined : live.get(name ?? '')
    if (running) live.delete(running.inbound)
    add(row, running)
  }
  // What only the controller has may run any group.
  if (rows && live.size) for (const name of groups.keys()) untold.add(name)
  for (const l of live.values()) add(null, l)
  return { listeners, groupPayloads, untold }
}

/** A listener as a search finds it: whole by its name or routing, or the rules that match. Null when nothing does. */
export function findRoute(route: ListenerRoute, needle: string): ListenerRoute | null {
  const q = needle.trim().toLowerCase()
  const has = (...texts: (string | null)[]) => texts.some((s) => s?.toLowerCase().includes(q))
  if (has(route.label, route.inbound, route.routing)) return route
  const parts = route.parts.flatMap((p) => {
    if (has(p.name)) return [p]
    const runs = p.runs.flatMap((run) => {
      if (has(run.group)) return [run]
      const rules = run.rules.filter((r) => has(r.text, targetLabel(r.target), r.target))
      return rules.length ? [{ ...run, rules }] : []
    })
    return runs.length ? [{ ...p, runs }] : []
  })
  return parts.length ? { ...route, parts } : null
}
