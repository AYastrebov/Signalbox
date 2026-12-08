// The copies of a listener that the hub runs for its users (specs/31-users.md, stage 1b), as the
// controller names them: `<listener>.<user id>.<tag>`. The pages show them as the one listener the
// operator made. A listener without a name is `listener-<row id>` there.
import type { Connection, Rule } from '../types/api'

const COPY = /^(.+)\.[0-9a-f]{16}\.[0-9a-f]{8}$/

/** The listener a controller name is a user's copy of; null for any other name. */
export const copiedListener = (name: string): string | null => COPY.exec(name)?.[1] ?? null

const renamed = (payload: string, from: string, to: string) => (payload.startsWith(`${from} (`) ? to + payload.slice(from.length) : payload)

/** `connections` under their listeners' names. Whatever isn't a copy's stays the same object. */
export function underListeners(connections: Connection[]): Connection[] {
  let out = connections
  connections.forEach((c, i) => {
    const from = c.metadata.inboundName
    const inboundName = copiedListener(from)
    if (inboundName === null) return
    if (out === connections) out = connections.slice()
    out[i] = { ...c, rulePayload: renamed(c.rulePayload, from, inboundName), metadata: { ...c.metadata, inboundName } }
  })
  return out
}

/** The rules of each listener once, however many users have a copy of it. */
export function rulesOnce(rules: Rule[]): Rule[] {
  const shown = new Map<string, string>()
  return rules.flatMap((r) => {
    const from = r.shoes?.inbound ?? ''
    const inbound = copiedListener(from)
    if (inbound === null) return [r]
    if (!shown.has(inbound)) shown.set(inbound, from)
    if (shown.get(inbound) !== from) return []
    return [{ ...r, payload: renamed(r.payload, from, inbound), shoes: { ...r.shoes, inbound } }]
  })
}
