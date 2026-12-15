// IP addresses and networks, as numbers.

export interface Ip {
  v6: boolean
  n: bigint
}

/** An IPv4 or IPv6 literal (brackets allowed), with IPv4-mapped IPv6 read as IPv4 (`to_canonical`). */
export function parseIp(text: string): Ip | null {
  const s = text.trim().replace(/^\[(.*)\]$/, '$1')
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s)
  if (v4) {
    const parts = v4.slice(1).map(Number)
    if (parts.some((p) => p > 255)) return null
    return { v6: false, n: parts.reduce((a, p) => (a << 8n) | BigInt(p), 0n) }
  }
  if (!s.includes(':') || !/^[0-9a-fA-F:.]+$/.test(s)) return null
  let body = s
  const tail = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(body)
  if (tail) {
    const ip = parseIp(tail[1])
    if (!ip) return null
    body = `${body.slice(0, tail.index)}${(ip.n >> 16n).toString(16)}:${(ip.n & 0xffffn).toString(16)}`
  }
  const halves = body.split('::')
  if (halves.length > 2) return null
  const groups = (h: string) => (h === '' ? [] : h.split(':'))
  const head = groups(halves[0])
  const rest = halves.length === 2 ? groups(halves[1]) : []
  const fill = 8 - head.length - rest.length
  if ((halves.length === 1 && fill !== 0) || fill < 0) return null
  const all = [...head, ...Array<string>(fill).fill('0'), ...rest]
  if (all.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null
  return { v6: true, n: all.reduce((a, g) => (a << 16n) | BigInt(parseInt(g, 16)), 0n) }
}

const bits = (ip: Ip) => (ip.v6 ? 128n : 32n)
export interface Net extends Ip {
  prefix: bigint
}

/** `a.b.c.d/len` or `v6/len`, without IPv4-mapped folding; null if it doesn't parse. */
export function parseCidr(text: string): Net | null {
  const m = /^([^/]+)\/(\d{1,3})$/.exec(text.trim())
  if (!m) return null
  const s = m[1].replace(/^\[(.*)\]$/, '$1')
  const ip = parseIp(s)
  if (!ip) return null
  const prefix = BigInt(Number(m[2]))
  if (prefix > bits(ip)) return null
  return { ...ip, prefix }
}

export const shift = (net: Net) => bits(net) - net.prefix
export const contains = (net: Net, ip: Ip) => net.v6 === ip.v6 && ip.n >> shift(net) === net.n >> shift(net)
