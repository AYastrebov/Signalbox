// A DNS group's static hosts as rows, and back (specs/28-shoes-0.3.7.md, B2). shoes reads a map
// of hostname to one IP or a list of them (StaticHosts, src/dns/hosts.rs:22-64 at v0.3.7). The
// rows keep what a map can't: a host not named yet, and the same name typed twice. Neither is
// written; the section reports them instead.
import { isObj } from './field-shape'

type Obj = Record<string, unknown>

/** One hostname and its addresses. `list` keeps a one-address list written as a list. */
export interface HostRow {
  host: string
  ips: string[]
  list: boolean
}

/** The rows of a `hosts` value, or null when only YAML can keep it (not a map of IPs). */
export function readHosts(value: unknown): HostRow[] | null {
  if (value === undefined || value === null) return []
  if (!isObj(value)) return null
  const rows: HostRow[] = []
  for (const [host, ips] of Object.entries(value)) {
    if (typeof ips === 'string') rows.push({ host, ips: [ips], list: false })
    else if (Array.isArray(ips) && ips.every((ip) => typeof ip === 'string')) rows.push({ host, ips: [...ips], list: true })
    else return null
  }
  return rows
}

/** The rows that can be written: named, each name once (the first row with it). */
export function writableRows(rows: HostRow[]): HostRow[] {
  const seen = new Set<string>()
  return rows.filter((r) => {
    if (r.host === '' || seen.has(r.host)) return false
    seen.add(r.host)
    return true
  })
}

/**
 * The `hosts` value for `rows`. One address writes a string unless it was read as a list; no
 * rows write no key (undefined). Rows that read back as `original` return it, so an unchanged
 * save is byte-equal.
 */
export function writeHosts(rows: HostRow[], original: unknown): unknown {
  const out: Obj = {}
  // defineProperty keeps a `__proto__` host a plain key (the rules flag it as no hostname).
  for (const r of writableRows(rows)) {
    const value = r.list || r.ips.length !== 1 ? [...r.ips] : r.ips[0]
    Object.defineProperty(out, r.host, { value, enumerable: true, writable: true, configurable: true })
  }
  if (JSON.stringify(out) === JSON.stringify(original)) return original
  if (Object.keys(out).length === 0) return original === null ? null : undefined
  return out
}

/** The first row a map can't hold: an unnamed host, or a name an earlier row has. */
export function unwritable(rows: HostRow[]): { kind: 'noName' } | { kind: 'sameName'; name: string } | null {
  const seen = new Set<string>()
  for (const r of rows) {
    if (r.host === '') return { kind: 'noName' }
    if (seen.has(r.host)) return { kind: 'sameName', name: r.host }
    seen.add(r.host)
  }
  return null
}
