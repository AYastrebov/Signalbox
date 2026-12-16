// What the mock hub's applied entries make of the mock controller: its listeners, groups, servers and
// rules, under the names shoes gives them (src/control/catalog.rs, src/control/rules.rs at
// panel-0.3.8-5). The hub lists its entries here and the controller reads them, like the users' doors
// (doors.ts). In direct mode there is no hub, and the controller keeps its own fixed setup.
import { isPool, readChains, readMembers, unwrappedHop, type GroupMember } from '../forms/group-members'
import { entryPositions } from '../components/listeners/listener-info'
import { layersOf, ruleExpression } from '../utils/rule-origin'
import type { GroupProxy, LeafProxy, RelayProxy } from '../types/api'
import type { EntryRow } from '../types/hub'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])

export interface MockInbound {
  name: string
  type: string
  network: 'tcp' | 'udp'
  weight: number
}

/** One rule as it runs: its condition as shoes prints it, and where it sends what matches. */
export interface MockRule {
  inbound: string
  /** The layer it runs in; a listener's own when there's none. */
  scope?: string
  /** A copy of a rule of the layer above. */
  inherited?: boolean
  criteria: string
  expression: unknown
  proxy: string
}

export interface MockSetup {
  inbounds: MockInbound[]
  leaves: LeafProxy[]
  relays: RelayProxy[]
  groups: GroupProxy[]
  rules: MockRule[]
}

let list: (() => Obj[]) | null = null
/** Sets where the mock controller learns of the hub's applied entries, in the order shoes reads them. */
export function provideMockConfig(entries: () => Obj[]): void {
  list = entries
}
/** The hub's entries, or null without a hub. */
export const mockConfig = (): Obj[] | null => list?.() ?? null

/** What a client's protocol is called (protocol_type), and whether it carries UDP. */
const CLIENT_TYPES: Record<string, [string, boolean]> = {
  direct: ['Direct', true],
  wireguard: ['WireGuard', true],
  hysteria2: ['Hysteria2', true],
  tuic: ['TUIC', true],
  http: ['HTTP', false],
  socks: ['Socks5', false],
  shadowsocks: ['Shadowsocks', true],
  snell: ['Snell', true],
  vless: ['VLESS', true],
  vmess: ['Vmess', true],
  trojan: ['Trojan', false],
  anytls: ['AnyTLS', true],
}
const INBOUND_TYPES: Record<string, string> = { ...Object.fromEntries(Object.entries(CLIENT_TYPES).map(([k, [v]]) => [k, v])), hysteria2: 'hysteria2', tuic: 'tuic', mixed: 'Mixed', tun: 'Tun' }
const QUIC = new Set(['hysteria2', 'tuic', 'wireguard'])

/** A protocol inside its wrappers: TLS, Reality, WebSocket and the like carry another. */
function innermost(protocol: unknown): string {
  let p = protocol
  for (let depth = 0; isObj(p) && depth < 8; depth++) {
    const targets = [p.default_tls_target, ...['tls_targets', 'reality_targets', 'shadowtls_targets'].flatMap((k) => (isObj(p) && isObj(p[k]) ? Object.values(p[k] as Obj) : [])), ...asList(p.targets)]
    const inner = isObj(p.protocol) ? p.protocol : targets.filter(isObj).map((t) => t.protocol).find(isObj)
    if (!inner) return typeof p.type === 'string' ? p.type : ''
    p = inner
  }
  return ''
}

const pick = (o: Obj, ...keys: string[]) => keys.map((k) => o[k]).find((v) => v !== undefined && v !== null)

/**
 * Every client and group of `entries`, and each listener's rules written out, a rule group's in place
 * of its name, then those of each layer under it: its own, or the rules above once more.
 */
export function mockSetup(written: Obj[]): MockSetup {
  const entries = asCounted(written)
  const out: MockSetup = { inbounds: [], leaves: [], relays: [], groups: [], rules: [] }
  const ruleGroups = new Map(entries.flatMap((e) => (typeof e.rule_group === 'string' ? [[e.rule_group, asList(e.rules ?? e.rule)] as const] : [])))
  const leaf = (name: string, client: Obj): LeafProxy => {
    const [type, udp] = CLIENT_TYPES[innermost(client.protocol)] ?? [innermost(client.protocol), false]
    return { name, type, udp, alive: true, history: [] }
  }
  // A listener's rules may use a group's, whose clients are named after the group's own entry.
  const names = new Map<unknown, string>()
  entries.forEach((entry, at) => {
    let ordinal = 0
    const client = (v: unknown): void => {
      if (!isObj(v)) return
      if (isPool(v)) return asList(v.pool).forEach(client)
      const c = v as Obj
      if (isObj(c.protocol) && c.protocol.peer_client_chain) chains(c.protocol.peer_client_chain)
      ordinal++
      const plain = innermost(c.protocol) === 'direct' && !('address' in c) && !('bind_interface' in c)
      const name = typeof c.name === 'string' ? c.name : plain ? 'DIRECT' : `client-${at + 1}-${ordinal}`
      names.set(c, name)
      if (name !== 'DIRECT') out.leaves.push(leaf(name, c))
    }
    const chains = (value: unknown) => readChains(value, '').forEach((m) => m.hops.forEach(client))
    if ('client_group' in entry) readMembers(entry).forEach((m) => m.hops.forEach(client))
    else {
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) return v.forEach(walk)
        if (!isObj(v)) return
        for (const [k, x] of Object.entries(v)) {
          if (k === 'client_chain' || k === 'client_chains') chains(x)
          else walk(x)
        }
      }
      walk(entry)
      // With no rules of its own a listener gets shoes' default one, whose direct client has no name.
      if (isServer(entry) && !asList(pick(entry, 'rules', 'rule')).length) out.leaves.push(leaf(`client-${at + 1}-1`, { protocol: { type: 'direct' } }))
    }
  })

  const hop = (h: unknown): string => (typeof h === 'string' ? (h === 'direct' ? 'DIRECT' : h) : isPool(h) ? `pool[${asList(h.pool).map(hop).join(' | ')}]` : (names.get(h) ?? 'DIRECT'))
  const chain = (m: GroupMember) => (m.hops.length === 1 ? hop(m.hops[0]) : `chain[${m.hops.map(hop).join(' -> ')}]`)

  entries.forEach((entry, at) => {
    if (typeof entry.client_group === 'string') {
      const all = readMembers(entry).map((m, i) => {
        const one = unwrappedHop(m)
        if (one !== undefined) return hop(one)
        const name = m.name ?? `chain-${at + 1}-${i + 1}`
        out.relays.push({ name, type: 'Relay', all: m.hops.map(hop), udp: false, alive: true, history: [] })
        return name
      })
      const common = { name: entry.client_group, all, udp: true, alive: true, history: [] }
      if (entry.type === 'selector') out.groups.push({ ...common, type: 'Selector', now: all.find((n) => n === (entry.default === 'direct' ? 'DIRECT' : entry.default)) ?? all[0] })
      else if (entry.type === 'url-test') out.groups.push({ ...common, type: 'URLTest', now: all[0], udpNow: all[0], testUrl: String(entry.url ?? ''), health: 'healthy' })
      else out.groups.push({ ...common, type: 'LoadBalance' })
      return
    }
    const tun = isTun(entry)
    if (!isServer(entry) && !tun) return
    const type = tun ? 'tun' : innermost(entry.protocol)
    const name = typeof entry.name === 'string' ? entry.name : `${tun ? 'tun' : 'inbound'}-${at + 1}`
    out.inbounds.push({ name, type: INBOUND_TYPES[type] ?? type, network: QUIC.has(type) ? 'udp' : 'tcp', weight: [5, 3, 1, 2, 1][out.inbounds.length % 5] })
    const running = (rules: unknown) =>
      asList(rules)
        .flatMap((r) => (typeof r === 'string' ? (ruleGroups.get(r) ?? BUILT_IN[r] ?? []) : [r]))
        .filter(isObj)
        .map((rule) => {
          const routes = readChains(pick(rule, 'client_chains', 'client_chain', 'client_proxies', 'client_proxy'), '').map(chain)
          const proxy = rule.action === 'block' ? 'REJECT' : routes.length > 1 ? `routes[${routes.join(' | ')}]` : (routes[0] ?? 'DIRECT')
          return { ...condition(rule), proxy }
        })
    const done: { scope: string; rules: ReturnType<typeof running> }[] = []
    for (const [i, { scope, rules }] of layersOf(entry).entries()) {
      const bare = !i && !asList(pick(entry, 'rules', 'rule')).length
      const own = bare ? [{ ...condition({ masks: '0.0.0.0/0' }), proxy: tun ? 'DIRECT' : `client-${at + 1}-1` }] : running(rules)
      const above = done.filter((d) => scope.startsWith(`${d.scope}/`)).sort((a, b) => b.scope.length - a.scope.length)[0]
      const here = own.length ? own : (above?.rules ?? [])
      done.push({ scope, rules: here })
      for (const r of here) out.rules.push({ inbound: name, scope, ...(own.length ? {} : { inherited: true }), ...r })
    }
  })
  // A group carries UDP when a member does, a chain when its last hop does (dto.rs `supports_udp`).
  const udp = (name: string, seen: string[] = []): boolean => {
    if (name === 'DIRECT') return true
    if (seen.includes(name)) return false
    const node = out.leaves.find((l) => l.name === name)
    if (node) return node.udp
    const held = out.groups.find((g) => g.name === name)?.all ?? out.relays.find((r) => r.name === name)?.all.slice(-1) ?? []
    return held.some((n) => udp(n, [...seen, name]))
  }
  for (const p of [...out.groups, ...out.relays]) p.udp = udp(p.name)
  return out
}

/** The entries in the order shoes counts them, a PEM for each certificate path included: `entryPositions`, for rows. */
function asCounted(entries: Obj[]): Obj[] {
  const rows = entries.map((entry, index): EntryRow => ({ source: 'main', index, kind: 'client_group' in entry ? 'client_group' : isServer(entry) ? 'server' : 'pem' in entry ? 'pem' : 'certificate_source' in entry ? 'certificate_source' : 'unknown', entry }))
  const out: Obj[] = []
  for (const [key, at] of entryPositions(rows)) out[at - 1] = entries[Number(key.split(':')[1])]
  return Array.from(out, (e) => e ?? {})
}

const isServer = (e: Obj) => 'protocol' in e && ('address' in e || 'path' in e)
const isTun = (e: Obj) => !('protocol' in e) && ('device_name' in e || 'device_fd' in e)

/** shoes' own rule groups. */
const BUILT_IN: Record<string, Obj[]> = {
  'allow-all-direct': [{ action: 'allow', client_chain: 'direct' }],
  'block-all': [{ action: 'block' }],
}

/** A rule's condition, as written and as shoes prints it. */
function condition(rule: Obj): { expression: unknown; criteria: string } {
  return { expression: pick(rule, 'masks', 'mask', 'conditions') ?? '0.0.0.0/0', criteria: ruleExpression(rule) }
}

/** Whether a connection matches, for the conditions the demo can tell: names, every address, networks. */
export function matches(expression: unknown, to: { host: string; network: string }): boolean {
  if (typeof expression === 'string') {
    const [name] = expression.split(':')
    return name === '0.0.0.0/0' || name === '::/0' || name === '*' || (!!to.host && (to.host === name || to.host.endsWith(`.${name}`)))
  }
  if (Array.isArray(expression)) return expression.some((e) => matches(e, to))
  if (!isObj(expression)) return false
  if ('masks' in expression) return matches(expression.masks, to)
  if ('any' in expression) return asList(expression.any).some((e) => matches(e, to))
  if ('all' in expression) return asList(expression.all).every((e) => matches(e, to))
  if ('not' in expression) return !matches(expression.not, to)
  if ('network' in expression) return asList(expression.network).includes(to.network)
  return false
}
