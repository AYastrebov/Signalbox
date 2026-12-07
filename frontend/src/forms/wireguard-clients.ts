// A WireGuard listener's clients (specs/32-amneziawg.md): which listeners have them, taking one out,
// and what a change to the listener means for them.
import { isPlain, parseRange, SHARED_KEYS } from './amnezia'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** What a client's config repeats from its listener, spelled one way. */
function shared(entry: Obj): string | null {
  const p = entry.protocol
  if (!isObj(p) || p.type !== 'wireguard') return null
  const addresses = [entry.address ?? entry.addresses].flat().map((a) => /:(\d+)$/.exec(String(a))?.[1] ?? '')
  const amnezia = isObj(p.amnezia) && !isPlain(p.amnezia) ? p.amnezia : {}
  const values = SHARED_KEYS.map((k) => {
    const v = amnezia[k]
    // Off and absent are one, and so are a number and the range of only it.
    if (v === undefined || v === null || v === 0 || v === false || v === '') return null
    return parseRange(v)?.join('-') ?? v
  })
  return JSON.stringify([p.private_key, p.mtu ?? null, addresses, values])
}

/**
 * How many clients need a new config after a listener's change: every one it had, when the change
 * is to something their configs repeat (the key, the port, the MTU or a shared AmneziaWG value);
 * else none. One client's own key is only its own.
 */
export function clientsNeedingConfigs(before: Obj, after: Obj): number {
  const [a, b] = [shared(before), shared(after)]
  if (a === null || b === null || a === b) return 0
  const peers = (before.protocol as Obj).peers
  return Array.isArray(peers) ? peers.length : 0
}

/** Whether an entry is a WireGuard listener, whose clients are its peers. */
export function isWireguardListener(entry: Obj | null): boolean {
  return !!entry && 'address' in entry && isObj(entry.protocol) && entry.protocol.type === 'wireguard'
}

/** A WireGuard listener without the client of this public key. */
export function withoutClient(entry: Obj, publicKey: string): Obj {
  const p = entry.protocol as Obj
  const peers = Array.isArray(p.peers) ? p.peers : []
  return { ...entry, protocol: { ...p, peers: peers.filter((x) => !isObj(x) || String(x.public_key).trim() !== publicKey) } }
}
