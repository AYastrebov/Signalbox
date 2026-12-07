// The addresses a listener's clients can't reach (specs/32-amneziawg.md, stage 1): one block rule
// at the head of the listener's `rules`, which RouteChoice shows as a choice of its own beside
// the routing. shoes proxies a client's connections from the host itself, so without it a tunnel's
// client reaches whatever listens on the host's loopback, the controller included.
//
// With `sniff` on, address rules still see the address the client dialled, never the name it
// claims (shoes' docs, "TCP Hostname Sniffing"), so a first block rule holds.

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** `local`: the host itself. `private`: that and the networks around it. */
export type Guard = 'none' | 'local' | 'private'

/** This host and link: Linux takes a connection to 0.0.0.0 or :: as one to loopback. */
const LOCAL = ['0.0.0.0/8', '127.0.0.0/8', '169.254.0.0/16', '::/128', '::1/128', 'fe80::/10']
/** RFC 1918, carrier-grade NAT (and Tailscale), and IPv6 unique local. */
const PRIVATE = ['10.0.0.0/8', '100.64.0.0/10', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7']

const MASKS: Record<Exclude<Guard, 'none'>, string[]> = { local: LOCAL, private: [...LOCAL, ...PRIVATE] }

/** What routing with nothing else said is, once it has to be written out. */
const DIRECT = 'allow-all-direct'

/** The block rule of a guard. */
const guardRule = (guard: Exclude<Guard, 'none'>): Obj => ({ masks: MASKS[guard], action: 'block' })

function guardOf(rule: unknown): Guard {
  if (!isObj(rule) || rule.action !== 'block' || Object.keys(rule).length !== 2 || !Array.isArray(rule.masks)) return 'none'
  const masks = rule.masks
  for (const guard of ['local', 'private'] as const) {
    if (masks.length === MASKS[guard].length && MASKS[guard].every((m) => masks.includes(m))) return guard
  }
  return 'none'
}

/** A `rules` value as its guard and the routing after it. A guard with nothing after it isn't one. */
export function splitGuard(rules: unknown): { guard: Guard; rest: unknown } {
  if (Array.isArray(rules) && rules.length > 1) {
    const guard = guardOf(rules[0])
    if (guard !== 'none') return { guard, rest: rules.slice(1) }
  }
  return { guard: 'none', rest: rules }
}

/** The routing `rest` behind a guard. */
export function withGuard(guard: Guard, rest: unknown): unknown {
  if (guard === 'none') return rest
  const list = rest === undefined || rest === null ? [DIRECT] : Array.isArray(rest) ? rest : [rest]
  return [guardRule(guard), ...list]
}
