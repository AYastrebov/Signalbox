// The Exits page's rows (specs/37-exits-and-routing.md, "Putting the two sources together"): the
// config's client groups, which know what a member is, joined with the controller's, which knows
// whether it works. Either may be missing: direct mode has no config, and a stopped shoes no
// controller.
import { inlineClientNames } from '../../forms/entry-references'
import { isPool, memberControlName, readMembers, unwrappedHop, type GroupMember } from '../../forms/group-members'
import { isGroup, isRelay, type GroupProxy, type Proxy } from '../../types/api'
import type { EntryRow } from '../../types/hub'
import { defaultDirects } from '../../utils/direct-routes'
import { entryPositions, renderOrder, rowKey } from '../listeners/listener-info'
import { clientLayers } from './exit-info'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])

/** A server, a chain or another exit inside an exit, or the server an exit is. */
export interface ExitMember {
  key: string
  /** What the controller calls it: tests, the switch and traffic go by it. Null while shoes doesn't run it. */
  control: string | null
  /** Its own name. A server without one goes by what it is. */
  name: string | null
  /** A server's protocols (`VLESS · Reality`), or the controller's type where the config says nothing. */
  what: string
  address: string
  /** A chain's hops, in order; empty for anything else. */
  hops: string[]
  /** It is another exit, by this name. */
  exit: string | null
}

export interface ExitData {
  key: string
  name: string
  /** Null where only the controller has it. */
  row: EntryRow | null
  /** Null where shoes doesn't run it: disabled, not applied yet, or shoes is down. */
  live: GroupProxy | null
  /** `round-robin`, `selector`, `url-test`, or an unknown one as written. */
  type: string
  /** An exit of one server is that server: one line, with no list under it. */
  server: ExitMember | null
  members: ExitMember[]
}

/** A server written into a rule, which no group holds. */
export interface LooseServer extends ExitMember {
  control: string
  /** The entry it is written in, where the config says. */
  owner: EntryRow | null
}

const LIVE_TYPES: Record<GroupProxy['type'], string> = { LoadBalance: 'round-robin', Selector: 'selector', URLTest: 'url-test' }

export const groupName = (r: EntryRow): string | null => (typeof r.entry?.client_group === 'string' && r.entry.client_group !== '' ? r.entry.client_group : null)

/** One hop in words: another exit's name, a server's name or what it is, `a | b` for a pool. */
function hopText(hop: unknown): string {
  if (typeof hop === 'string') return hop === 'direct' ? 'DIRECT' : hop
  if (isPool(hop)) return asList(hop.pool).map(hopText).join(' | ')
  if (!isObj(hop)) return String(hop)
  if (typeof hop.name === 'string') return hop.name
  return [clientLayers(hop), addressOf(hop)].filter(Boolean).join(' · ')
}
const addressOf = (client: Obj) => (typeof client.address === 'string' ? client.address : '')

/** A pool hop of a live chain (`pool[a | b]`) holds these. */
const poolNames = (hop: string) => /^pool\[(.*)\]$/.exec(hop)?.[1].split(' | ') ?? [hop]

function fromConfig(m: GroupMember, control: string | null, exits: ReadonlySet<string>): Omit<ExitMember, 'key'> {
  const hop = unwrappedHop(m)
  if (hop === undefined) return { control, name: m.name ?? null, what: '', address: '', hops: m.hops.map(hopText), exit: null }
  if (typeof hop === 'string') return { control, name: hop === 'direct' ? 'DIRECT' : hop, what: '', address: '', hops: [], exit: exits.has(hop) ? hop : null }
  const client = isObj(hop) ? hop : {}
  const plain = memberControlName(m) === 'DIRECT'
  return { control, name: plain ? 'DIRECT' : typeof client.name === 'string' ? client.name : null, what: plain ? '' : clientLayers(client), address: addressOf(client), hops: [], exit: null }
}

function fromLive(name: string, proxies: Record<string, Proxy>): Omit<ExitMember, 'key'> {
  const p = proxies[name]
  const other = !!p && isGroup(p)
  return { control: name, name, what: p && !other && !isRelay(p) && name !== 'DIRECT' ? p.type : '', address: '', hops: isRelay(p) ? p.all : [], exit: other ? name : null }
}

/**
 * Every exit in the config's order, then those only the controller has. `rows` are the hub's rows of
 * every kind, or null where there is no config to read; `proxies` null where shoes doesn't answer.
 *
 * A group joins its entry by name, which shoes allows once. Its members join by position: shoes keeps
 * their order, and it's all that tells what `client-5-2` is. Where the counts differ, the running
 * group isn't the one written (an apply is under way), and its members show as the controller has them.
 */
export function exitRows(rows: EntryRow[] | null, proxies: Record<string, Proxy> | null): ExitData[] {
  const live = Object.values(proxies ?? {}).filter(isGroup)
  const entries = renderOrder(rows ?? []).filter((r) => r.kind === 'client_group')
  const exits = new Set([...entries.flatMap((r) => groupName(r) ?? []), ...live.map((g) => g.name)])
  const keyed = (list: Omit<ExitMember, 'key'>[]) => list.map((m, i) => ({ ...m, key: `${i}:${m.control ?? ''}` }))

  const out = entries.map((row): ExitData => {
    const name = groupName(row)
    const group = name !== null && row.enabled !== false ? (live.find((g) => g.name === name) ?? null) : null
    const written = row.entry ? readMembers(row.entry) : []
    const members = keyed(
      group && group.all.length !== written.length
        ? group.all.map((n) => fromLive(n, proxies!))
        : written.map((m, i) => fromConfig(m, group?.all[i] ?? null, exits)),
    )
    const type = typeof row.entry?.type === 'string' ? row.entry.type : 'round-robin'
    return { key: rowKey(row), name: name ?? '', row, live: group, type, members, server: oneServer(type, members) }
  })
  const known = new Set(out.flatMap((e) => (e.live ? [e.name] : [])))
  for (const g of live) {
    if (known.has(g.name)) continue
    const members = keyed(g.all.map((n) => fromLive(n, proxies!)))
    const type = LIVE_TYPES[g.type]
    out.push({ key: `live:${g.name}`, name: g.name, row: null, live: g, type, members, server: oneServer(type, members) })
  }
  return out
}

/** A round robin of one server has nobody to take turns with: it is the server. */
const oneServer = (type: string, [only, more]: ExitMember[]) =>
  type === 'round-robin' && only && !more && !only.exit && !only.hops.length && only.name !== 'DIRECT' ? only : null

/** Servers a listener or a rule group names directly, in the order the controller lists them. */
export function looseServers(rows: EntryRow[] | null, proxies: Record<string, Proxy> | null): LooseServer[] {
  if (!proxies) return []
  const all = Object.values(proxies)
  const held = new Set(all.flatMap((p) => (isGroup(p) ? p.all : isRelay(p) ? p.all.flatMap(poolNames) : [])))
  const defaults = defaultDirects(proxies)
  const running = (rows ?? []).filter((r) => r.entry && r.enabled !== false)
  const named = new Map(running.flatMap((r) => inlineClientNames(r.entry!).map((c) => [c.name, { row: r, path: c.path }] as const)))
  const positions = entryPositions(rows ?? [])
  const at = new Map(running.map((r) => [positions.get(rowKey(r)), r]))

  return all.flatMap((p): LooseServer[] => {
    if (isGroup(p) || isRelay(p) || p.name === 'DIRECT' || p.type === 'Reject' || held.has(p.name) || defaults.has(p.name)) return []
    const known = named.get(p.name)
    const owner = known?.row ?? at.get(Number(/^client-(\d+)-\d+$/.exec(p.name)?.[1])) ?? null
    // A WireGuard server's way to its peer sits inside a group's member, not beside it.
    if (owner?.kind === 'client_group') return []
    const client = known ? known.path.split('.').slice(0, -1).reduce<unknown>((v, k) => (v as Obj | undefined)?.[k], known.row.entry) : null
    return [{ key: `live:${p.name}`, control: p.name, name: p.name, what: isObj(client) ? clientLayers(client) : p.type, address: isObj(client) ? addressOf(client) : '', hops: [], exit: null, owner }]
  })
}
