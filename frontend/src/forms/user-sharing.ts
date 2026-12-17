// How a listener is shared with users (specs/31-users.md): a WireGuard one has them as clients; of
// any other, each has a copy, on a port of their own with a password of their own, or a path of its
// WebSocket, on its one port. The hub decides (sidecar/src/user_listeners.rs); this is what the
// panel needs to ask the right thing.
import type { EntryRow } from '../types/hub'
import { isWireguardListener } from './wireguard-clients'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

const SHAREABLE = new Set(['vless', 'tuic', 'tuicv5', 'trojan', 'hysteria2', 'hy2', 'socks', 'socks5', 'http', 'shadowsocks', 'ss', 'anytls'])

/** Every protocol at the end of a listener's layers can be shared. */
function shareable(protocol: unknown): boolean {
  if (!isObj(protocol)) return false
  const type = String(protocol.type)
  let targets: unknown[]
  if (type === 'tls') {
    if (isObj(protocol.shadowtls_targets) && Object.keys(protocol.shadowtls_targets).length) return false
    targets = [protocol.tls_targets, protocol.reality_targets].flatMap((t) => (isObj(t) ? Object.values(t) : []))
    if (isObj(protocol.default_tls_target)) targets.push(protocol.default_tls_target)
  } else if (type === 'websocket' || type === 'ws') targets = [protocol.targets ?? []].flat()
  else if (type === 'xhttp' || type === 'splithttp') targets = [protocol]
  else return SHAREABLE.has(type)
  return targets.length > 0 && targets.every((t) => isObj(t) && shareable(t.protocol))
}

export type SharedBy = 'clients' | 'copies'

/** How users would have a listener; null for one that can't be shared. The hub may still refuse it. */
export function sharedBy(entry: Obj | null): SharedBy | null {
  if (isWireguardListener(entry)) return 'clients'
  return entry && typeof entry.address === 'string' && shareable(entry.protocol) ? 'copies' : null
}

/** Each user can have a path of it: its only way in is one WebSocket with one target. */
export function takesPaths(entry: Obj | null): boolean {
  if (sharedBy(entry) !== 'copies') return false
  let layer = entry!.protocol as Obj
  while (layer.type === 'tls') {
    const ways = [layer.tls_targets, layer.reality_targets].flatMap((t) => (isObj(t) ? Object.values(t) : []))
    if (isObj(layer.default_tls_target)) ways.push(layer.default_tls_target)
    if (ways.length !== 1) return false
    layer = (ways[0] as Obj).protocol as Obj
  }
  if (layer.type !== 'websocket' && layer.type !== 'ws') return false
  const targets = [layer.targets].flat() as Obj[]
  const path = targets[0].matching_path ?? '/'
  return targets.length === 1 && typeof path === 'string' && /^\/[^?#]*$/.test(path)
}

/** The users of a shared listener have a path of it each. */
export const hasPaths = (row: Pick<EntryRow, 'entry' | 'users' | 'user_ports'>) =>
  row.users !== undefined && !row.user_ports && sharedBy(row.entry) === 'copies'

/** A listener whose connections a reload of shoes ends at once (the hub's `impact.rs`). */
export function isQuic(entry: Obj | null): boolean {
  const type = isObj(entry?.protocol) ? String(entry.protocol.type) : ''
  return entry?.transport === 'quic' || ['hysteria2', 'hy2', 'tuic', 'tuicv5'].includes(type)
}

/** As many ports as the hub takes. */
export const MAX_USER_PORTS = 1000

/** A hundred ports nothing else has, for users' copies of a listener. */
export function freeUserPorts(used: ReadonlyArray<readonly [number, number]>): { first: number; last: number } {
  for (let first = 20000; first < 32000; first += 100) {
    if (!used.some(([from, to]) => from <= first + 99 && first <= to)) return { first, last: first + 99 }
  }
  return { first: 20000, last: 20099 }
}

/** The typed range; null when it isn't one the hub takes. */
export function readPorts(first: string | number, last: string | number): { first: number; last: number } | null {
  const [a, b] = [first, last].map((v) => (/^\d+$/.test(String(v).trim()) ? Number(v) : 0))
  return a >= 1 && a <= b && b <= 65535 && b - a < MAX_USER_PORTS ? { first: a, last: b } : null
}
