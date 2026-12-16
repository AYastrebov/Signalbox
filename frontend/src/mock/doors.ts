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

/** A layer of the listener, as it stands behind a door: the one target of its WebSocket is at their position. */
const layer = (scope: string, { position }: Door) => (position === undefined ? scope : scope.replace('/websocket/0', `/websocket/${position}`))
const through = (payload: string, door: Door) => payload.replace(/^\S+ \(([^)]*)\)/, (_, scope: string) => `${door.inbound} (${layer(scope, door)})`)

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

/**
 * The rules of a shared listener under the names it runs by: once for each user's copy, or once with
 * a target for each user's path, whose rules the hub writes out. Without users it doesn't run.
 */
export function rulesByDoors(rules: Rule[]): Rule[] {
  const doors = list()
  const out: Rule[] = []
  const as = (r: Rule, door: Door): Rule => ({ ...r, payload: through(r.payload, door), shoes: { ...r.shoes, inbound: door.inbound, scope: layer(r.shoes.scope, door) } })
  for (const inbound of new Set(rules.map((r) => r.shoes.inbound))) {
    const own = rules.filter((r) => r.shoes.inbound === inbound)
    const of = doors.get(inbound)
    const paths = of?.some((d) => d.position !== undefined)
    // A WireGuard listener's users are clients of the one listener.
    if (!of || of.some((d) => d.address)) out.push(...own)
    else if (!paths) for (const door of of) out.push(...own.map((r) => as(r, door)))
    else {
      const inside = (r: Rule) => r.shoes.scope.includes('/websocket/0')
      out.push(...own.filter((r) => !inside(r)).map((r) => as(r, of[0])))
      for (const door of of) {
        for (const r of own.filter(inside).map((x) => as(x, door))) {
          if (r.shoes.scope.endsWith(`/websocket/${door.position}`)) delete r.shoes.inherited
          out.push(r)
        }
      }
    }
  }
  return out.map((r, index) => ({ ...r, index }))
}
