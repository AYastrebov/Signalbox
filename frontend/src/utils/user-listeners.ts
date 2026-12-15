// The listeners that the hub runs for users (specs/31-users.md), as the controller names them. The
// pages show them as the one listener the operator made. Copies of it, one for each user, are
// `<listener>.<user id>.<tag>`. A listener whose users have a path each is `<listener>.<mark>.<tag>`,
// where the tag is the start of the mark, and each user is a target of its WebSocket. A listener
// without a name is `listener-<row id>` there.
import type { Connection, Rule } from '../types/api'

const COPY = /^(.+)\.([0-9a-f]{16})\.[0-9a-f]{8}$/

const PATHS = /\.([0-9a-f]{8})[0-9a-f]{8}\.\1$/
/** Which target of the WebSocket a rule's scope is in. */
const TARGET = /\/websocket\/(\d+)/

/** The listener behind the name of one that runs for users; null for any other name. */
export const copiedListener = (name: string): string | null => COPY.exec(name)?.[1] ?? null

/** What a shared listener is called before the end that says whose it is. */
export const seatedName = ({ id, name }: { id: number; name?: string }): string => name ?? `listener-${id}`

/** Whose place it is: the user's id for a copy, the position for a path. */
function seatOf(from: string, payload: string): string | number | undefined {
  if (!PATHS.test(from)) return COPY.exec(from)?.[2]
  const at = TARGET.exec(payload)
  return at ? Number(at[1]) : undefined
}

/** `<inbound> (<scope>): <criteria>` as it would be if the listener ran itself. */
function renamed(payload: string, from: string, to: string): string {
  if (!payload.startsWith(`${from} (`)) return payload
  const rest = payload.slice(from.length)
  return to + (PATHS.test(from) ? rest.replace(TARGET, '/websocket/0') : rest)
}

/** `connections` under their listeners' names, with their seats. Whatever isn't a copy's stays the same object. */
export function underListeners(connections: Connection[]): Connection[] {
  let out = connections
  connections.forEach((c, i) => {
    const from = c.metadata.inboundName
    const inboundName = copiedListener(from)
    if (inboundName === null) return
    if (out === connections) out = connections.slice()
    out[i] = { ...c, seat: seatOf(from, c.rulePayload), rulePayload: renamed(c.rulePayload, from, inboundName), metadata: { ...c.metadata, inboundName } }
  })
  return out
}

/** The rules of each listener once, however many users have a copy or a path of it. */
export function rulesOnce(rules: Rule[]): Rule[] {
  const shown = new Map<string, string>()
  // The last path is always someone's; the others may be nobody's, with rules to block all.
  const last = new Map<string, number>()
  for (const { shoes } of rules) {
    const at = shoes && PATHS.test(shoes.inbound) && TARGET.exec(shoes.scope)
    if (at) last.set(shoes.inbound, Math.max(last.get(shoes.inbound) ?? 0, Number(at[1])))
  }
  return rules.flatMap((r) => {
    const from = r.shoes?.inbound ?? ''
    const inbound = copiedListener(from)
    if (inbound === null) return [r]
    if (!shown.has(inbound)) shown.set(inbound, from)
    if (shown.get(inbound) !== from) return []
    let scope = r.shoes.scope
    if (last.has(from)) {
      if (Number(TARGET.exec(scope)?.[1] ?? -1) !== last.get(from)) return []
      scope = scope.replace(TARGET, '/websocket/0')
    }
    return [{ ...r, payload: renamed(r.payload, from, inbound), shoes: { ...r.shoes, inbound, scope } }]
  })
}
