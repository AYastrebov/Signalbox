// Where traffic leaves straight from the server. A listener with no rules of its own gets shoes'
// default rule, allow everything, whose direct client has no name: the controller then calls it
// `client-<entry>-<n>` (control/catalog.rs, `visit_source_configs`) instead of DIRECT, and the
// pages would show it as an exit nobody made. It is DIRECT in all but name, so connections and
// rules go through `throughDirect` and `rulesThroughDirect` first, and `exitLabel` names it.
import type { Connection, Proxy, Rule } from '../types/api'
import { isGroup } from '../types/api'
import { t } from '../i18n'

const DIRECT = 'DIRECT'

/** The name the controller gives an unnamed client: `client-<entry>-<ordinal>`. */
const AUTO_NAME = /^client-\d+-\d+$/

/**
 * The direct leaves shoes named for a listener's default route: type Direct, an automatic name,
 * a member of no group. A Direct exit someone named, or one inside a group, stays an exit.
 */
export function defaultDirects(proxies: Record<string, Proxy>): Set<string> {
  const inGroups = new Set<string>()
  for (const p of Object.values(proxies)) if (isGroup(p)) for (const m of p.all) inGroups.add(m)
  return new Set(
    Object.values(proxies)
      .filter((p) => p.type === 'Direct' && AUTO_NAME.test(p.name) && !inGroups.has(p.name))
      .map((p) => p.name),
  )
}

export interface DirectRoutes {
  /** Listeners with a rule that sends traffic straight out, in rule order. */
  listeners: string[]
  /** Each default leaf's listeners: the card says whose default route it is. */
  owners: Map<string, string[]>
}

/** Who sends traffic straight out, from the controller's rules (users' copies already folded, `rulesOnce`). */
export function directRoutes(rules: readonly Rule[], defaults: ReadonlySet<string>): DirectRoutes {
  const listeners: string[] = []
  const owners = new Map<string, string[]>()
  const add = (list: string[], name: string) => {
    if (!list.includes(name)) list.push(name)
  }
  for (const r of [...rules].sort((a, b) => a.index - b.index)) {
    const inbound = r.shoes?.inbound
    if (!inbound) continue
    if (r.proxy === DIRECT || defaults.has(r.proxy)) add(listeners, inbound)
    if (defaults.has(r.proxy)) {
      const list = owners.get(r.proxy) ?? []
      add(list, inbound)
      owners.set(r.proxy, list)
    }
  }
  return { listeners, owners }
}

/** `connections` with a default route's name read as DIRECT. Whatever has none stays the same object. */
export function throughDirect(connections: Connection[], defaults: ReadonlySet<string>): Connection[] {
  if (defaults.size === 0) return connections
  return connections.map((c) =>
    c.chains.some((n) => defaults.has(n)) ? { ...c, chains: c.chains.map((n) => (defaults.has(n) ? DIRECT : n)) } : c,
  )
}

/** The same for the controller's rules: one that targets a default route targets DIRECT. */
export function rulesThroughDirect(rules: Rule[], defaults: ReadonlySet<string>): Rule[] {
  return rules.map((r) => (defaults.has(r.proxy) ? { ...r, proxy: DIRECT } : r))
}

/** An exit's name as the pages show it: shoes' two built-in ones in words, any other as it is. */
export function exitLabel(name: string): string {
  if (name === DIRECT) return t('common.exit.direct')
  if (name === 'REJECT') return t('common.exit.blocked')
  return name
}
