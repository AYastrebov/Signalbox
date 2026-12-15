// What the mock hub's users connect by, as the mock controller sees it (sidecar/src/user_listeners.rs):
// a copy of the listener, a target of its WebSocket, or an address in its tunnel. The hub lists them
// here, the controller gives each some of their listener's connections.
import type { Connection, Rule } from '../types/api'

interface Door {
  /** The listener's name as it runs for them. */
  inbound: string
  /** Their position, when each has a path. */
  position?: number
  /** Their address, when they are WireGuard clients. */
  address?: string
}

let list: () => Map<string, Door[]> = () => new Map()
/** Sets where the mock controller learns of the doors, by the listener as the operator named it. */
export function provideMockDoors(doors: () => Map<string, Door[]>): void {
  list = doors
}

const scope = ({ position }: Door) => (position === undefined ? 'root' : `root/websocket/${position}`)
const through = (payload: string, door: Door) => payload.replace(/^\S+ \(root\)/, `${door.inbound} (${scope(door)})`)

/** A shared listener's connections come by its users' doors; without users it doesn't run. */
export function byDoors(connections: Connection[]): Connection[] {
  const doors = list()
  return connections.flatMap((c) => {
    const of = doors.get(c.metadata.inboundName)
    if (!of) return [c]
    if (!of.length) return []
    const door = of[parseInt(c.id.slice(0, 8), 16) % of.length]
    return [{ ...c, rulePayload: through(c.rulePayload, door), metadata: { ...c.metadata, inboundName: door.inbound, ...(door.address ? { sourceIP: door.address } : {}) } }]
  })
}

/** Each target of a WebSocket with users' paths has the listener's rules for itself. */
export function rulesByDoors(rules: Rule[]): Rule[] {
  const doors = list()
  return rules
    .flatMap((r) => {
      const of = doors.get(r.shoes.inbound)?.filter((d) => d.position !== undefined)
      return of?.length ? of.map((d) => ({ ...r, payload: through(r.payload, d), shoes: { inbound: d.inbound, scope: scope(d) } })) : [r]
    })
    .map((r, index) => ({ ...r, index }))
}
