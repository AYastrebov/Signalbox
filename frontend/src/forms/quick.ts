// The short form of a listener (specs/35-simpler-flows.md, "The short form"): what the operator has
// to decide, read from the entry and written back to it. The entry is the full form's, so both
// forms edit one value and nothing is lost by switching. A preset says what its short form asks;
// for a listener that's already there `quickFor` reads it off the entry, and `besides` names the rest.
import { isObj, renameKey, withKey, type Obj } from './field-shape'
import type { QuickField } from './registry/types'

/** A listener on one `host:port`: not a list, a port range or a Unix socket. The port may be half typed. */
export function singleAddress(entry: Obj): { host: string; port: string } | null {
  if (typeof entry.address !== 'string' || Object.hasOwn(entry, 'path') || Object.hasOwn(entry, 'addresses')) return null
  const m = /^(.+):(\d{0,5})$/.exec(entry.address)
  return m ? { host: m[1], port: m[2] } : null
}

/** The same address on another port. */
export function withPort(entry: Obj, port: string): Obj {
  const at = singleAddress(entry)
  return at ? withKey(entry, 'address', `${at.host}:${port}`) : entry
}

const targets = (entry: Obj): Obj | null => {
  const p = entry.protocol
  return isObj(p) && p.type === 'tls' && isObj(p.reality_targets) ? p.reality_targets : null
}

/** The site a Reality listener imitates, when it has exactly one target. */
export function realitySite(entry: Obj): string | null {
  const map = targets(entry)
  const names = map ? Object.keys(map) : []
  return names.length === 1 && isObj(map![names[0]]) ? names[0] : null
}

/**
 * Another site: the target's server name, and its `dest` on port 443 when that was the old
 * name's (so a `dest` the operator set apart stays theirs).
 */
export function withRealitySite(entry: Obj, site: string): Obj {
  const old = realitySite(entry)
  if (old === null || old === site) return entry
  const protocol = entry.protocol as Obj
  const target = (protocol.reality_targets as Obj)[old] as Obj
  const dest = target.dest === undefined || target.dest === `${old}:443` ? `${site}:443` : target.dest
  const renamed = renameKey(protocol.reality_targets as Obj, old, site)
  return withKey(entry, 'protocol', withKey(protocol, 'reality_targets', withKey(renamed, site, withKey(target, 'dest', dest))))
}

const protocolType = (entry: Obj) => (isObj(entry.protocol) && typeof entry.protocol.type === 'string' ? entry.protocol.type : '')

/** The TLS target every server name gets: where a preset behind TLS keeps its certificate. */
export function defaultTlsTarget(entry: Obj): Obj | null {
  const p = entry.protocol
  return isObj(p) && p.type === 'tls' && isObj(p.default_tls_target) ? p.default_tls_target : null
}

/** Whether the entry still has the shape the short form's fields read: the full form may have changed it. */
export function quickFits(entry: Obj, fields: readonly QuickField[]): boolean {
  if (!singleAddress(entry)) return false
  return fields.every((f) =>
    f === 'reality-site'
      ? realitySite(entry) !== null
      : f === 'quic-identity'
        ? isObj(entry.quic_settings)
        : f === 'tls-identity'
          ? defaultTlsTarget(entry) !== null
          : f === 'routing' || protocolType(entry) === 'wireguard',
  )
}

const size = (v: unknown) => (isObj(v) ? Object.keys(v).length : 0)

/**
 * What the short form of a listener that's already there asks, beyond the name and the port: the
 * site or the certificate when it has exactly one, and the routing. Null when it has no short
 * form: it listens on several addresses, a port range or a Unix socket.
 */
export function quickFor(entry: Obj): QuickField[] | null {
  if (!singleAddress(entry) || !protocolType(entry)) return null
  const p = entry.protocol as Obj
  const others = size(p.tls_targets) + size(p.shadowtls_targets)
  if (isObj(entry.quic_settings)) return ['quic-identity', 'routing']
  if (realitySite(entry) !== null && !others && !defaultTlsTarget(entry)) return ['reality-site', 'routing']
  if (defaultTlsTarget(entry) && !others && !size(p.reality_targets)) return ['tls-identity', 'routing']
  return ['routing']
}

const IDENTITY = ['cert', 'key', 'certificate_source']

/**
 * The settings an entry has that its short form doesn't show, as paths: what the operator should
 * know is there before they take the short form for all of it. Where they are, never a value. The
 * protocol isn't among them: the row and the form's title say it.
 */
export function besides(entry: Obj, quick: readonly QuickField[]): string[][] {
  const shown = (path: string[], v: unknown) => {
    const key = path[path.length - 1]
    const under = path.slice(0, -1).join('.')
    if (key === 'type') return true
    // QUIC is what the certificate under its settings is for.
    if (key === 'transport' && v === 'quic') return true
    if (path.length === 1) return ['name', 'address'].includes(key) || (quick.includes('routing') && ['rules', 'rule'].includes(key))
    if (quick.includes('reality-site') && key === 'dest' && path[1] === 'reality_targets') return true
    if (quick.includes('wireguard-peers') && path.join('.') === 'protocol.peers') return true
    return IDENTITY.includes(key) && ((quick.includes('quic-identity') && under === 'quic_settings') || (quick.includes('tls-identity') && under === 'protocol.default_tls_target'))
  }
  const walk = (v: unknown, path: string[]): string[][] =>
    path.length && shown(path, v) ? [] : isObj(v) && size(v) ? Object.keys(v).flatMap((k) => walk(v[k], [...path, k])) : [path]
  return walk(entry, [])
}
