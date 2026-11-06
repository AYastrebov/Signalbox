// What the Exits page derives from `GET entries` rows (specs/27-protocol-forms.md, "Stage 3"):
// every client group by name, which entries use a group, and one line per member.
import { groupReferences } from '../../forms/exit-rules'
import { clientProtocolSpec } from '../../forms/registry'
import { t } from '../../i18n'
import type { EntryRow } from '../../types/hub'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])

/**
 * Every client group shoes reads, by name, from every source. A disabled panel row isn't
 * rendered, so shoes doesn't know its name and neither does this map.
 */
export function clientGroups(rows: EntryRow[]): Map<string, Obj> {
  const out = new Map<string, Obj>()
  for (const r of rows) {
    if (r.kind !== 'client_group' || !r.entry || (r.source === 'panel' && r.enabled === false)) continue
    const name = r.entry.client_group
    if (typeof name === 'string' && name && !out.has(name)) out.set(name, r.entry)
  }
  return out
}

/** The rows of every source whose entry names the group `name` (not the group itself). */
export function usedBy(rows: EntryRow[], name: string): EntryRow[] {
  return rows.filter((r) => r.entry && r.entry.client_group !== name && groupReferences(r.entry).includes(name))
}

/** A group's members as written: `client_proxies` or its alias, one value or a list. */
export function membersOf(entry: Obj | null): unknown[] {
  if (!entry) return []
  return asList('client_proxies' in entry ? entry.client_proxies : entry.client_proxy)
}

/** The protocol layers of an inline client, innermost first: `VLESS · Reality`. */
export function clientLayers(client: Obj): string {
  const outer: string[] = []
  let vision = false
  let p: unknown = client.protocol
  for (let depth = 0; isObj(p) && depth < 8; depth++) {
    const type = typeof p.type === 'string' ? p.type : ''
    const spec = clientProtocolSpec(type)
    outer.push(spec ? t(spec.clientTitleKey ?? spec.titleKey) : type)
    if (p.vision === true) vision = true
    p = spec?.clientCarries ? p.protocol : undefined
  }
  const names = outer.reverse()
  if (vision) names.push('Vision')
  return names.join(' · ')
}

/** One member, one line: `nl · VLESS · Reality · 203.0.113.7:443` for a server, the name for a group. */
export function memberLine(member: unknown): string {
  if (typeof member === 'string') return member
  if (!isObj(member)) return String(member)
  const parts = [typeof member.name === 'string' ? member.name : '', clientLayers(member), typeof member.address === 'string' ? member.address : '']
  return parts.filter((p) => p !== '').join(' · ')
}

/**
 * A one-server exit: a round-robin group of one inline client, named after the group. The
 * client gets a name, since an unnamed one would claim a position-based `client-<N>-<k>`.
 */
export function oneServerExit(name: string, client: Obj): Obj {
  return { client_group: name, client_proxies: [{ ...client, name: `${name}-1` }] }
}

/** Whether the group `name` is a selector or one of a selector's members: renaming it drops the saved pick. */
export function inSelector(groups: Map<string, Obj>, name: string, entry: Obj | null): boolean {
  if (entry?.type === 'selector') return true
  for (const g of groups.values()) if (g.type === 'selector' && membersOf(g).includes(name)) return true
  return false
}
