// What the Listeners page derives from `GET entries` rows: render order, the controller's
// default names, protocol layers, addresses and ports, names in use and rule groups.
import { hasPaths } from '../../forms/user-sharing'
import { isPlain } from '../../forms/amnezia'
import { inlineClientNames } from '../../forms/entry-references'
import type { EntryRow } from '../../types/hub'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A stable key for a row across reloads: panel rows by id, the others by source and index. */
export const rowKey = (r: EntryRow) => (r.source === 'panel' ? `panel:${r.id}` : `${r.source}:${r.index}`)

/**
 * Rows in the order shoes reads them: `main.yaml`, then the enabled panel rows (disabled ones
 * aren't rendered, so they sit with the panel rows but take no position), then the YAML editor's.
 */
export function renderOrder(rows: EntryRow[]): EntryRow[] {
  const by = (s: EntryRow['source']) => rows.filter((r) => r.source === s)
  return [...by('main'), ...by('panel'), ...by('custom')]
}

const isPemPath = (v: unknown): v is string => typeof v === 'string' && !v.trimStart().startsWith('-----BEGIN') && (/[\\/]/.test(v) || /\.(pem|crt|key)$/.test(v))

/** The PEM files an entry names by path: shoes reads each as an entry of its own (config/pem.rs). */
function pemPaths(v: unknown, out: Set<string>): void {
  if (Array.isArray(v)) return v.forEach((x) => pemPaths(x, out))
  if (!isObj(v)) return
  for (const [k, x] of Object.entries(v)) {
    const values = k === 'cert' || k === 'key' ? [x] : k === 'client_ca_certs' ? (Array.isArray(x) ? x : [x]) : null
    if (values) values.filter(isPemPath).forEach((path) => out.add(path))
    else pemPaths(x, out)
  }
}

/**
 * Where each running entry stands when shoes names what has no name (`inbound-N`, `client-N-1`),
 * counted from 1. shoes sorts the file first (`convert_cert_paths`, config/pem.rs at panel-0.3.8-5):
 * the PEMs, one more for every certificate path an entry names and no PEM has, the rest in order, the
 * client groups, then the listeners. A disabled entry stands nowhere. A listener users have copies of
 * doesn't run itself: they do, after the panel's listeners. One whose users have a path each runs in its place once
 * there is someone. `rows` are the rows of every kind.
 */
export function entryPositions(rows: EntryRow[]): Map<string, number> {
  const running = renderOrder(rows).filter((r) => !(r.source === 'panel' && r.enabled === false))
  const pems = running.filter((r) => r.kind === 'pem')
  const named = new Set(pems.map((r) => r.entry?.path))
  const paths = new Set<string>()
  for (const r of running) if (r.kind !== 'pem' && r.kind !== 'certificate_source') pemPaths(r.entry, paths)
  let next = 1
  const out = new Map<string, number>()
  const place = (r: EntryRow) => out.set(rowKey(r), next++)
  pems.forEach(place)
  next += [...paths].filter((p) => !named.has(p)).length
  running.filter((r) => !['pem', 'client_group', 'server'].includes(r.kind)).forEach(place)
  running.filter((r) => r.kind === 'client_group').forEach(place)
  const servers = running.filter((r) => r.kind === 'server')
  servers.filter((r) => r.source !== 'custom' && !r.user_ports && (!hasPaths(r) || r.users)).forEach(place)
  for (const r of servers) if (r.user_ports) next += r.users ?? 0
  servers.filter((r) => r.source === 'custom').forEach(place)
  return out
}

/**
 * The controller's name for every server and TUN row: its `name`, else `inbound-N` or `tun-N` by its
 * position (`entryPositions`, so `rows` are the rows of every kind). The panel knows a listener that
 * runs as its users' copies as `listener-<row id>` when it has no name (utils/user-listeners.ts), and
 * so one whose users have a path each.
 */
export function controlNames(rows: EntryRow[]): Map<string, string> {
  const positions = entryPositions(rows)
  const out = new Map<string, string>()
  for (const r of renderOrder(rows)) {
    if (r.kind !== 'server' && r.kind !== 'tun') continue
    const at = positions.get(rowKey(r))
    const name = typeof r.entry?.name === 'string' && r.entry.name ? r.entry.name : null
    if (name) out.set(rowKey(r), name)
    else if (r.user_ports || hasPaths(r)) out.set(rowKey(r), `listener-${r.id}`)
    else if (at !== undefined) out.set(rowKey(r), `${r.kind === 'tun' ? 'tun' : 'inbound'}-${at}`)
  }
  return out
}

export const LAYER_NAMES: Record<string, string> = {
  vless: 'VLESS',
  vmess: 'VMess',
  tls: 'TLS',
  hysteria2: 'Hysteria2',
  tuic: 'TUIC',
  tuicv5: 'TUIC',
  trojan: 'Trojan',
  shadowsocks: 'Shadowsocks',
  ss: 'Shadowsocks',
  anytls: 'AnyTLS',
  socks: 'SOCKS5',
  socks5: 'SOCKS5',
  http: 'HTTP',
  mixed: 'Mixed',
  'http+socks': 'Mixed',
  'socks+http': 'Mixed',
  websocket: 'WebSocket',
  ws: 'WebSocket',
  wireguard: 'WireGuard',
  snell: 'Snell',
  naiveproxy: 'NaiveProxy',
  naive: 'NaiveProxy',
  portforward: 'Port forward',
  forward: 'Port forward',
  xhttp: 'XHTTP',
  splithttp: 'XHTTP',
}

const firstValue = (v: unknown): Obj | null => {
  if (!isObj(v)) return null
  const first = Object.values(v)[0]
  return isObj(first) ? first : null
}

/** The protocol layers, innermost first, then the modifiers: `VLESS · Reality · Vision`. */
export function layers(entry: Obj | null): string {
  if (!entry) return ''
  const outer: string[] = []
  let vision = false
  let p: unknown = entry.protocol
  for (let depth = 0; isObj(p) && depth < 8; depth++) {
    const type = typeof p.type === 'string' ? p.type : ''
    if (type === 'tls') {
      const reality = firstValue(p.reality_targets)
      const tlsTarget = firstValue(p.tls_targets) ?? firstValue(p.sni_targets) ?? firstValue(p.targets) ?? (isObj(p.default_tls_target) ? p.default_tls_target : isObj(p.default_target) ? p.default_target : null)
      const shadow = reality || tlsTarget ? null : firstValue(p.shadowtls_targets)
      const target = reality ?? tlsTarget ?? shadow
      outer.push(reality ? 'Reality' : shadow ? 'ShadowTLS' : 'TLS')
      if (target?.vision === true) vision = true
      p = target?.protocol
      continue
    }
    if (type === 'websocket' || type === 'ws') {
      // The first target's protocol stands for the listener.
      const t = p.targets ?? p.target
      const first = Array.isArray(t) ? t[0] : t
      outer.push('WebSocket')
      p = isObj(first) ? first.protocol : undefined
      continue
    }
    outer.push(type === 'wireguard' && isObj(p.amnezia) && !isPlain(p.amnezia) ? 'AmneziaWG' : (LAYER_NAMES[type] ?? type))
    if (p.vision === true) vision = true
    p = p.protocol
  }
  const names = outer.reverse()
  if (vision) names.push('Vision')
  return names.join(' · ')
}

/** Where a server listens, as written: one address, a list, or a Unix path. */
export function addressText(entry: Obj | null): string {
  if (!entry) return ''
  const a = entry.address ?? entry.addresses
  if (Array.isArray(a)) return a.map(String).join(', ')
  if (typeof a === 'string') return a
  return typeof entry.path === 'string' ? entry.path : ''
}

/**
 * How a "used by" list names an entry that uses another: its own name (`name`, `client_group`,
 * `rule_source_group`, `rule_group`, `dns_group`); an unnamed server by where it listens and its protocol layers
 * (`0.0.0.0:443 · Trojan · TLS`) and an unnamed TUN by its device or address, so the operator
 * recognises it, not by the controller's internal `inbound-N`; else its position.
 */
export function useLabel(r: EntryRow): string {
  const e = r.entry ?? {}
  for (const k of ['name', 'client_group', 'rule_source_group', 'rule_group', 'dns_group']) if (typeof e[k] === 'string' && e[k]) return e[k] as string
  if (r.kind === 'server') {
    const label = [addressText(e), layers(e)].filter(Boolean).join(' · ')
    if (label) return label
  }
  if (r.kind === 'tun') {
    const label = typeof e.device_name === 'string' && e.device_name ? e.device_name : addressText(e)
    if (label) return label
  }
  return r.name ?? `#${r.index + 1}`
}

/** The port ranges an address list covers: `host:443`, `[::]:443`, `host:20000-20010`. */
function addressRanges(value: unknown): Array<[number, number]> {
  const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]
  const out: Array<[number, number]> = []
  for (const addr of list) {
    const m = /:(\d{1,5})(?:-(\d{1,5}))?$/.exec(String(addr).trim())
    if (!m) continue
    const from = Number(m[1])
    const to = m[2] ? Number(m[2]) : from
    if (from <= to) out.push([from, to])
  }
  return out
}

/** The port ranges a row holds: a server's addresses and its users' ports, or the controller's `clash_api_address`. */
export function entryRanges(r: EntryRow): Array<[number, number]> {
  const e = r.entry
  if (!e) return []
  if (r.kind === 'server') return [...addressRanges(e.address ?? e.addresses), ...(r.user_ports ? [[r.user_ports.first, r.user_ports.last] satisfies [number, number]] : [])]
  if (r.kind === 'clash_api') return addressRanges(e.clash_api_address)
  return []
}

/** Port ranges other listeners and the controller hold, in any source. */
export const rangesInUse = (rows: EntryRow[], except?: string) => rows.filter((r) => !except || rowKey(r) !== except).flatMap(entryRanges)

/** The tunnel networks of every WireGuard listener and TUN, in any source: a new listener's must be another. */
export function networksInUse(rows: EntryRow[]): string[] {
  return rows.flatMap((r) => {
    const e = r.entry
    if (!e) return []
    const list = r.kind === 'tun' ? e.address : isObj(e.protocol) && e.protocol.type === 'wireguard' ? e.protocol.addresses : []
    // A TUN's address has its netmask beside it: the /24 the panel gives one.
    return (Array.isArray(list) ? list : [list]).filter((a): a is string => typeof a === 'string').map((a) => (a.includes('/') ? a : `${a}/24`))
  })
}

/** Control names other entries define (servers' and TUNs' `name`, `client_group`, inline clients' `name`), for the form's name check. */
export function namesInUse(rows: EntryRow[], except?: string): string[] {
  const out = new Set<string>()
  for (const r of rows) {
    if (except && rowKey(r) === except) continue
    const e = r.entry
    if (!e) continue
    if ((r.kind === 'server' || r.kind === 'tun') && typeof e.name === 'string') out.add(e.name)
    if (typeof e.client_group === 'string') out.add(e.client_group)
    // Inline clients claim controller names too (control/catalog.rs:263-287 at shoes v0.3.7).
    for (const c of inlineClientNames(e)) out.add(c.name)
  }
  return [...out]
}

/**
 * The names other entries of `kind` hold, from every source, a disabled panel row's included (the
 * hub's name check counts it, so re-enabling it can't clash), for a rule group's, DNS group's,
 * certificate source's or PEM's name check: each kind is its own namespace (names.rs `namespace`),
 * but rule groups and rule-set groups share one (rule_set/mod.rs:603-626 at shoes v0.3.7), so
 * either kind gets both kinds' names.
 */
export function kindNamesInUse(rows: EntryRow[], kind: 'rule_group' | 'rule_source_group' | 'dns_group' | 'certificate_source' | 'pem', except?: string): string[] {
  const kinds: string[] = kind === 'rule_group' || kind === 'rule_source_group' ? ['rule_group', 'rule_source_group'] : [kind]
  const out = new Set<string>()
  for (const r of rows) {
    if (!kinds.includes(r.kind) || (except && rowKey(r) === except)) continue
    const name = r.entry?.[r.kind]
    if (typeof name === 'string' && name) out.add(name)
  }
  return [...out]
}

/** Ports other listeners and the controller use, ranges expanded, for the form's port warning. */
export function portsInUse(rows: EntryRow[], except?: string): number[] {
  const out = new Set<number>()
  for (const [from, to] of rangesInUse(rows, except)) for (let port = from; port <= to; port++) out.add(port)
  return [...out]
}

/**
 * `global_settings.default_dns` from whichever source holds the settings (one across all of
 * them; a disabled panel row doesn't count): what a listener or TUN without `dns` inherits
 * (spec 28 B4; validate.rs:315-321 at v0.3.7). Undefined when unset.
 */
export function globalDefaultDns(rows: EntryRow[]): unknown {
  const row = rows.find((r) => r.kind === 'global_settings' && r.entry && !(r.source === 'panel' && r.enabled === false))
  const settings = row?.entry ? (row.entry.global_settings ?? row.entry.global_limits) : undefined
  const dns = settings && typeof settings === 'object' ? (settings as Record<string, unknown>).default_dns : undefined
  return dns === null ? undefined : dns
}

/**
 * Whether a client may need to skip certificate checks for this listener (spec 29's "The
 * certificate is self-signed" switch): it serves a certificate of its own (a TLS target, the
 * default one, or QUIC settings) that isn't from an ACME source. Reality has no certificate.
 */
export function mayBeSelfSigned(entry: Obj | null, rows: EntryRow[]): boolean {
  if (!entry) return false
  const acme = new Set(
    rows.flatMap((r) => (r.kind === 'certificate_source' && r.entry && r.entry.type === 'acme' && typeof r.entry.certificate_source === 'string' ? [r.entry.certificate_source] : [])),
  )
  const identities: Obj[] = []
  const protocol = isObj(entry.protocol) ? entry.protocol : {}
  if (isObj(protocol.tls_targets)) identities.push(...Object.values(protocol.tls_targets).filter(isObj))
  if (isObj(protocol.default_tls_target)) identities.push(protocol.default_tls_target)
  if (isObj(entry.quic_settings)) identities.push(entry.quic_settings)
  else if (['hysteria2', 'hy2', 'tuic', 'tuicv5'].includes(String(protocol.type))) identities.push({})
  return identities.some((i) => !(typeof i.certificate_source === 'string' && acme.has(i.certificate_source)))
}

/**
 * Whether sharing a listener can set `reload_grace_secs` (spec 31): not when it is set, and not in
 * settings outside the panel's rows, which the hub doesn't edit.
 */
export function canSetReloadGrace(rows: EntryRow[]): boolean {
  return rows.every((r) => {
    if (r.kind !== 'global_settings' || (r.source === 'panel' && r.enabled === false)) return true
    const settings = r.source === 'panel' ? r.entry?.global_settings : undefined
    return typeof settings === 'object' && settings !== null && !('reload_grace_secs' in settings)
  })
}

/**
 * `global_settings.rule_cache_dir` from whichever source holds the settings, null when none
 * sets it: where shoes keeps downloaded rule sets, which the panel asks for before it offers a
 * remote rule-set source (spec 28 B11).
 */
export function globalRuleCacheDir(rows: EntryRow[]): string | null {
  const row = rows.find((r) => r.kind === 'global_settings' && r.entry && !(r.source === 'panel' && r.enabled === false))
  const settings = row?.entry ? (row.entry.global_settings ?? row.entry.global_limits) : undefined
  const dir = settings && typeof settings === 'object' ? (settings as Record<string, unknown>).rule_cache_dir : undefined
  return typeof dir === 'string' && dir !== '' ? dir : null
}

/**
 * Every entry of `kind` by its name key, from every source, first one winning; a disabled panel
 * row isn't rendered, so it's left out. What a form looks across (EntryForm's `ruleGroups`,
 * `dnsGroups`, `clientGroups`, `certificateSources`).
 */
export function entriesByName(rows: EntryRow[], kind: 'client_group' | 'rule_group' | 'rule_source_group' | 'dns_group' | 'certificate_source' | 'pem'): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>()
  for (const r of rows) {
    const name = r.entry?.[kind]
    if (r.kind !== kind || !r.entry || (r.source === 'panel' && r.enabled === false)) continue
    if (typeof name === 'string' && name && !out.has(name)) out.set(name, r.entry)
  }
  return out
}

/**
 * Every rule group and rule-set group by name, from every source: one namespace in shoes
 * (rule_set/mod.rs:603-626 at v0.3.7). What a form's `ruleGroups` holds; `isSourceGroup` and
 * `isPolicyGroup` (forms/routing-rules.ts) tell the kinds apart.
 */
export function ruleGroupsByName(rows: EntryRow[]): Map<string, Record<string, unknown>> {
  const out = entriesByName(rows, 'rule_group')
  for (const [name, entry] of entriesByName(rows, 'rule_source_group')) if (!out.has(name)) out.set(name, entry)
  return out
}
