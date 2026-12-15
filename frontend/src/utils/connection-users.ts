// Whose each connection is (specs/31-users.md), from what the hub says of its users: someone with a
// copy of the listener is told by their id in its name, someone with a path by its position
// (`seat`, utils/user-listeners.ts), and someone with a WireGuard key by the tunnel address the
// connection comes from. The panel guesses nobody: what can't be told has no user.
import type { Connection, ConnectionUser } from '../types/api'
import type { User } from '../types/hub'
import { contains, parseCidr, parseIp, type Net } from './ip'
import { seatedName } from './user-listeners'

export type UserFinder = (c: Connection) => ConnectionUser | undefined

type Tunnel = Array<{ net: Net; user: ConnectionUser }>

/** The user whose network `ip` is in; nobody when there are several. */
function inTunnel(tunnel: Tunnel, ip: string): ConnectionUser | undefined {
  const at = parseIp(ip)
  const found = new Set(at ? tunnel.filter(({ net }) => contains(net, at)).map(({ user }) => user) : [])
  return found.size === 1 ? [...found][0] : undefined
}

export function userFinder(users: readonly User[]): UserFinder {
  const byId = new Map<string, ConnectionUser>()
  const byPosition = new Map<string, ConnectionUser>()
  const tunnels = new Map<string, Tunnel>()
  for (const { id, name, listeners } of users) {
    const user = { id, name }
    byId.set(id, user)
    for (const l of listeners) {
      if (l.position !== undefined) byPosition.set(`${seatedName(l)}/${l.position}`, user)
      const nets = l.addresses.flatMap((a) => parseCidr(a) ?? [])
      if (!nets.length) continue
      // shoes calls a listener without a name `inbound-N`, which says nothing of which it is.
      const tunnel = tunnels.get(l.name ?? '') ?? []
      tunnels.set(l.name ?? '', [...tunnel, ...nets.map((net) => ({ net, user }))])
    }
  }
  return ({ seat, metadata: { inboundName, sourceIP } }) => {
    if (typeof seat === 'string') return byId.get(seat)
    if (seat !== undefined) return byPosition.get(`${inboundName}/${seat}`)
    const tunnel = tunnels.get(inboundName) ?? (inboundName.startsWith('inbound-') ? tunnels.get('') : undefined)
    return tunnel && inTunnel(tunnel, sourceIP)
  }
}

/** `connections` with their users. Whatever is nobody's stays the same object. */
export function withUsers(connections: Connection[], find: UserFinder): Connection[] {
  return connections.map((c) => {
    const user = find(c)
    return user ? { ...c, user } : c
  })
}
