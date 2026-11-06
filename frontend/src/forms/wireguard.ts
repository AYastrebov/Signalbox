// Helpers for the WireGuard server form: the next free IPv4 tunnel address for a new peer.

const toInt = (ip: string): number | null => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim())
  if (!m) return null
  const parts = m.slice(1).map(Number)
  if (parts.some((p) => p > 255)) return null
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0
}
const toIp = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')

/** `10.0.0.1/24` → its address and prefix; null for anything else (IPv6 included). */
function cidr(text: string): { ip: number; prefix: number } | null {
  const [ip, len] = text.trim().split('/')
  const n = toInt(ip ?? '')
  const prefix = len === undefined ? 32 : Number(len)
  if (n === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null
  return { ip: n, prefix }
}

const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : [])

/**
 * The first host address in the interface's IPv4 network that neither the interface nor a peer
 * uses, as a /32 (`10.0.0.2/32`). Null when the interface has no IPv4 network with a free host.
 */
export function nextPeerAddress(interfaceAddresses: unknown, peers: unknown): string | null {
  const iface = list(interfaceAddresses).map(cidr).find((c) => c && c.prefix < 31)
  if (!iface) return null
  const used = new Set<number>([iface.ip])
  for (const peer of Array.isArray(peers) ? peers : []) {
    const ips = peer && typeof peer === 'object' ? (peer as Record<string, unknown>).allowed_ips : undefined
    for (const c of list(ips).map(cidr)) if (c) used.add(c.ip)
  }
  const size = 2 ** (32 - iface.prefix)
  const network = Math.floor(iface.ip / size) * size
  // Skip the network and broadcast addresses.
  for (let n = network + 1; n < network + size - 1; n++) if (!used.has(n)) return `${toIp(n)}/32`
  return null
}
