// What a listener's `rules` begin with, apart from its routing: the addresses its clients can't reach (specs/32-amneziawg.md, stage 1): one block rule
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

/**
 * A rule that sends DNS queries for the tunnel's own addresses to a resolver. An imported server's
 * clients ask it at that address, as they did before (stage 4). It goes ahead of the guard, which
 * may block the tunnel's network.
 */
export const resolverRule = (ips: string[], resolver: string): Obj => ({
  masks: ips.map((ip) => (ip.includes(':') ? `[${ip}]:53` : `${ip}:53`)),
  action: 'allow',
  override_address: resolver,
})

function isResolver(rule: unknown): rule is Obj {
  return (
    isObj(rule) &&
    rule.action === 'allow' &&
    Object.keys(rule).length === 3 &&
    /:53$/.test(String(rule.override_address)) &&
    Array.isArray(rule.masks) &&
    rule.masks.length > 0 &&
    rule.masks.every((m) => /^(\d+\.\d+\.\d+\.\d+|\[[0-9a-f:.]+\]):53$/i.test(String(m)))
  )
}

/** What comes ahead of a listener's routing, and the routing. */
export interface Guarded {
  guard: Guard
  rest: unknown
  /** The tunnel's own DNS (resolverRule). */
  resolver?: Obj
}

/** A `rules` value as its guard and the routing after it. A guard with nothing after it isn't one. */
export function splitGuard(rules: unknown): Guarded {
  if (!Array.isArray(rules)) return { guard: 'none', rest: rules }
  const resolver = isResolver(rules[0]) && rules.length > 1 ? rules[0] : undefined
  const after = resolver ? rules.slice(1) : rules
  const guard = after.length > 1 ? guardOf(after[0]) : 'none'
  return { guard, rest: guard === 'none' ? after : after.slice(1), ...(resolver ? { resolver } : {}) }
}

/** How many rules come ahead of the routing. */
export const aheadOf = (g: Guarded) => (g.resolver ? 1 : 0) + (g.guard === 'none' ? 0 : 1)

/** The routing `rest` behind a guard, and behind the tunnel's own DNS. */
export function withGuard(guard: Guard, rest: unknown, resolver?: Obj): unknown {
  if (guard === 'none' && !resolver) return rest
  const list = rest === undefined || rest === null ? [DIRECT] : Array.isArray(rest) ? rest : [rest]
  return [...(resolver ? [resolver] : []), ...(guard === 'none' ? [] : [guardRule(guard)]), ...list]
}
