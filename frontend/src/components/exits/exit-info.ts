// What the Exits page derives from `GET entries` rows (specs/27-protocol-forms.md, "Stage 3"):
// every client group by name, which entries use a group, and one line per member.
import { groupReferences } from '../../forms/entry-references'
import { isPool, memberControlName, readMembers, unwrappedHop, wrapHop, type GroupMember } from '../../forms/group-members'
import { t } from '../../i18n'
import { entriesByName, LAYER_NAMES } from '../listeners/listener-info'
import type { EntryRow } from '../../types/hub'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])

/**
 * Every client group shoes reads, by name, from every source. A disabled panel row isn't
 * rendered, so shoes doesn't know its name and neither does this map.
 */
export const clientGroups = (rows: EntryRow[]): Map<string, Obj> => entriesByName(rows, 'client_group')

/** The rows of every source whose entry names the group `name` (not the group itself). */
export function usedBy(rows: EntryRow[], name: string): EntryRow[] {
  return rows.filter((r) => r.entry && r.entry.client_group !== name && groupReferences(r.entry).includes(name))
}

/** A group's members as shoes 0.3.7 reads them, from either spelling (forms/group-members.ts). */
export function membersOf(entry: Obj | null): GroupMember[] {
  return entry ? readMembers(entry) : []
}

const CLIENT_LAYERS: Record<string, string> = { ...LAYER_NAMES, reality: 'Reality', shadowtls: 'ShadowTLS', sudoku_mask: 'Sudoku' }

/** The protocol layers of an inline client, innermost first: `VLESS · Reality`. */
export function clientLayers(client: Obj): string {
  const outer: string[] = []
  let vision = false
  let p: unknown = client.protocol
  for (let depth = 0; isObj(p) && depth < 8; depth++) {
    const type = typeof p.type === 'string' ? p.type : ''
    outer.push(type === 'direct' ? t('exits.direct') : (CLIENT_LAYERS[type] ?? type))
    if (p.vision === true) vision = true
    p = p.protocol
  }
  const names = outer.reverse()
  if (vision) names.push('Vision')
  return names.join(' · ')
}

/** One hop, one line: `nl · VLESS · Reality · 203.0.113.7:443` for a server, the name for a group, `a | b` for a pool. */
function hopLine(hop: unknown): string {
  if (typeof hop === 'string') return hop
  if (isPool(hop)) return asList(hop.pool).map(hopLine).join(' | ')
  if (!isObj(hop)) return String(hop)
  const parts = [typeof hop.name === 'string' ? hop.name : '', clientLayers(hop), typeof hop.address === 'string' ? hop.address : '']
  return parts.filter((p) => p !== '').join(' · ')
}

/** One member, one line: a server or a group as its hop, a chain as its hops in order (`nl → de`), a named chain after its name. */
export function memberLine(member: GroupMember | unknown): string {
  if (!isMember(member)) return hopLine(member)
  const hop = unwrappedHop(member)
  if (hop !== undefined) return hopLine(hop)
  const hops = member.hops.map(hopLine).join(' → ')
  return member.name !== undefined ? `${member.name}: ${hops}` : hops
}

const isMember = (v: unknown): v is GroupMember => isObj(v) && Array.isArray(v.hops) && typeof v.hopPath === 'function'

/**
 * A one-server exit: a round-robin group of one inline client, named after the group, written
 * as shoes 0.3.7's one alternative (`client_chains: [{chain: [client]}]`). The client gets a
 * name, since an unnamed one would claim a position-based `client-<N>-<k>`.
 */
export function oneServerExit(name: string, client: Obj): Obj {
  return { client_group: name, client_chains: [wrapHop({ ...client, name: `${name}-1` })] }
}

/** Whether the group `name` is a selector or one of a selector's members: renaming it drops the saved pick. */
export function inSelector(groups: Map<string, Obj>, name: string, entry: Obj | null): boolean {
  if (entry?.type === 'selector') return true
  for (const g of groups.values()) if (g.type === 'selector' && membersOf(g).some((m) => memberControlName(m) === name)) return true
  return false
}
