// Cross-field rules for stage 4's certificate kinds: certificate sources (files and ACME), PEMs,
// and a TLS target's or `quic_settings`' identity (specs/27-protocol-forms.md, "Stage 4",
// Certificates). Each rule cites where shoes v0.3.6 refuses the case, by path under src/.
import { isObj } from './field-shape'
import { samePath } from '../lib/paths'
import { protocolSpec } from './registry'
import { parseIp, type Ip } from './routing-rules'
import type { FieldProblem } from './rules'

type Obj = Record<string, unknown>

/** Every entry the certificate rules look across, from all sources. */
export interface CertificateContext {
  /** Every certificate source by name; the edited one may be in it under its old or new name. */
  sources: Map<string, Obj>
  /** Every server entry. */
  servers: Obj[]
  /** Every PEM entry's name. */
  pems: string[]
  /** The hub's config dir, which shoes runs in: relative paths resolve against it. */
  configDir?: string
}

const present = (v: unknown) => v !== undefined && v !== null
const filled = (v: unknown) => present(v) && v !== ''
const join = (...parts: string[]) => parts.filter((p) => p !== '').join('.')
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])
const msg = (key: string) => `forms.problem.${key}`

/** certificates/mod.rs:40-52: PEM text where a file path belongs. */
const inline = (v: unknown) => typeof v === 'string' && (v.trimStart().startsWith('-----BEGIN') || /[\r\n]/.test(v))

/** A DNS name ACME takes (mod.rs:440-461): lowercase ASCII labels, a dot, no IP. */
function acmeDomain(d: unknown): boolean {
  if (typeof d !== 'string' || d.length > 253 || !d.includes('.') || parseIp(d)) return false
  return d.split('.').every((l) => l.length > 0 && l.length <= 63 && !l.startsWith('-') && !l.endsWith('-') && /^[a-z0-9-]+$/.test(l))
}

/** acme.rs:30-55: HTTPS, or HTTP to a numeric loopback address; no credentials or fragment. */
function directoryOk(v: unknown): boolean {
  if (typeof v !== 'string' || v.includes('#')) return false
  let u: URL
  try {
    u = new URL(v)
  } catch {
    return false
  }
  if (u.hostname === '' || u.username !== '' || u.password !== '') return false
  if (u.protocol === 'https:') return true
  const ip = parseIp(u.hostname)
  const loopback = !!ip && (ip.v6 ? ip.n === 1n : ip.n >> 24n === 127n)
  return u.protocol === 'http:' && loopback
}

interface Socket {
  ip: Ip
  port: number
}

/** A SocketAddr literal: `ip:port` or `[ip]:port`. */
function socket(v: unknown): Socket | null {
  if (typeof v !== 'string') return null
  const m = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(v.trim())
  const ip = m ? parseIp(m[1]) : null
  const port = m ? Number(m[2]) : NaN
  return ip && port <= 65535 ? { ip, port } : null
}

const unspecified = (ip: Ip) => ip.n === 0n
const sameIp = (a: Ip, b: Ip) => a.v6 === b.v6 && a.n === b.n

/** addresses_overlap (mod.rs:755-757). */
const overlap = (a: Socket, b: Socket) => a.port === b.port && (sameIp(a.ip, b.ip) || unspecified(a.ip) || unspecified(b.ip))

/** A server's listen addresses: `host:port` or `host:from-to`; a hostname may be any IP. */
function serverBinds(server: Obj): Array<{ ip: Ip | null; from: number; to: number }> {
  const out: Array<{ ip: Ip | null; from: number; to: number }> = []
  for (const a of asList(present(server.address) ? server.address : server.addresses)) {
    const m = /^(.*):(\d{1,5})(?:-(\d{1,5}))?$/.exec(String(a).trim())
    if (!m) continue
    out.push({ ip: parseIp(m[1]), from: Number(m[2]), to: Number(m[3] ?? m[2]) })
  }
  return out
}

/** A server that listens on TCP addresses (not a Unix path), as shoes reads its transport. */
function tcpAddressed(server: Obj): boolean {
  const p = isObj(server.protocol) ? server.protocol : {}
  const forced = typeof p.type === 'string' ? (p.type === 'wireguard' ? 'udp' : protocolSpec(p.type)?.transport) : undefined
  const transport = forced ?? (typeof server.transport === 'string' ? server.transport : 'tcp')
  return transport === 'tcp' && (present(server.address) || present(server.addresses))
}

const serverName = (s: Obj) => (typeof s.name === 'string' ? s.name : String(s.address ?? s.addresses ?? ''))

/** A TLS protocol's targets by server name (`tls_targets` and its aliases) and its default one. */
function tlsTargets(p: Obj): { named: Map<string, Obj>; fallback?: Obj } {
  const named = new Map<string, Obj>()
  for (const k of ['tls_targets', 'sni_targets', 'targets']) {
    if (isObj(p[k])) for (const [sni, t] of Object.entries(p[k])) if (isObj(t)) named.set(sni, t)
  }
  const def = isObj(p.default_tls_target) ? p.default_tls_target : isObj(p.default_target) ? p.default_target : undefined
  return { named, fallback: def }
}

/** Every TLS target in a server protocol and its SNI (none for a default one), at any depth (visit_proxy, mod.rs:484-525). */
function visitTargets(p: unknown, out: Array<{ sni?: string; target: Obj }>) {
  if (!isObj(p)) return
  const type = p.type
  if (type === 'tls') {
    const { named, fallback } = tlsTargets(p)
    for (const [sni, t] of named) {
      out.push({ sni, target: t })
      visitTargets(t.protocol, out)
    }
    if (fallback) {
      out.push({ target: fallback })
      visitTargets(fallback.protocol, out)
    }
    for (const k of ['shadowtls_targets', 'reality_targets']) {
      if (isObj(p[k])) for (const t of Object.values(p[k])) if (isObj(t)) visitTargets(t.protocol, out)
    }
  } else if (type === 'websocket' || type === 'ws') {
    for (const t of asList(p.targets ?? p.target)) if (isObj(t)) visitTargets(t.protocol, out)
  } else if (type === 'xhttp' || type === 'splithttp') visitTargets(p.protocol, out)
}

/**
 * The checks for one `certificate_source` entry on its own: the name, a files source's paths, an
 * ACME source's domains, directory, contacts, challenge and state_dir (NamedSource and AcmeConfig,
 * certificates/mod.rs:27-86, validated at :426-480 and :571-592). `ctx.pems` names every PEM.
 */
export function certSourceRules(entry: Obj, ctx: Pick<CertificateContext, 'pems'> = { pems: [] }): FieldProblem[] {
  const out: FieldProblem[] = []
  const name = entry.certificate_source
  // mod.rs:571-583: "invalid or duplicate certificate_source name"; the hub refuses a duplicate.
  if (typeof name !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(name)) out.push({ path: 'certificate_source', messageKey: msg('cert.name') })
  if (entry.type === 'files') {
    for (const k of ['cert', 'key']) {
      const v = entry[k]
      // mod.rs:587-592: "file source requires cert/key paths".
      if (!filled(v)) out.push({ path: k, messageKey: msg('required') })
      // mod.rs:40-52: "requires a file path, not inline material".
      else if (inline(v)) out.push({ path: k, messageKey: msg('cert.inline') })
      // A files source reads its paths as is (mod.rs:589-597), so a PEM's name is a missing file.
      else if (typeof v === 'string' && ctx.pems.includes(v)) out.push({ path: k, messageKey: msg('cert.pemName'), params: { name: v } })
    }
    return out
  }
  if (entry.type !== 'acme') return out
  // mod.rs:47-51: ca_cert is a path too.
  if (inline(entry.ca_cert)) out.push({ path: 'ca_cert', messageKey: msg('cert.inline') })
  // acme.rs:30-55.
  if (!directoryOk(entry.directory_url)) out.push({ path: 'directory_url', messageKey: msg('cert.directory') })
  // mod.rs:426-436: "ACME requires state_dir; terms_of_service must not be empty when specified".
  if (!filled(entry.state_dir)) out.push({ path: 'state_dir', messageKey: msg('required') })
  if (entry.terms_of_service === '') out.push({ path: 'terms_of_service', messageKey: msg('cert.terms') })
  const domains = asList(entry.domains)
  // mod.rs:437-439: "ACME requires 1 to 100 explicit domains".
  if (domains.length === 0 || domains.length > 100) out.push({ path: 'domains', messageKey: msg('cert.domainsCount') })
  else {
    // mod.rs:440-461: unique lowercase ASCII DNS names, no wildcards or IPs.
    const seen = new Set<unknown>()
    domains.forEach((d, i) => {
      if (!acmeDomain(d) || seen.has(d)) out.push({ path: `domains.${i}`, messageKey: msg('cert.domain') })
      seen.add(d)
    })
  }
  // mod.rs:462-468: "ACME contacts must be mailto: URLs".
  asList(entry.contacts).forEach((v, i) => {
    if (typeof v !== 'string' || !v.startsWith('mailto:') || /[\r\n]/.test(v)) out.push({ path: `contacts.${i}`, messageKey: msg('cert.contact') })
  })
  const ch = isObj(entry.challenge) ? entry.challenge : {}
  if (ch.type === 'http01') {
    const listen = asList(ch.listen)
    // mod.rs:469-475: "HTTP-01 requires explicit listen addresses with nonzero ports".
    if (listen.length === 0 || listen.length > 16) out.push({ path: 'challenge.listen', messageKey: msg('cert.listenCount') })
    listen.forEach((a, i) => {
      const s = socket(a)
      if (!s || s.port === 0) out.push({ path: `challenge.listen.${i}`, messageKey: msg('cert.listen') })
    })
  }
  return out
}

/**
 * The checks an ACME source needs the other entries for, using every source: a state_dir another
 * source has, HTTP-01 addresses that overlap another source's or a TCP listener's, TLS targets
 * bound to it with a server name outside its domains, and TLS-ALPN-01 without a TCP TLS target
 * for every domain (certificates/mod.rs:600-736). A files source has none.
 */
export function acmeRules(entry: Obj, ctx: CertificateContext): FieldProblem[] {
  const out: FieldProblem[] = []
  if (entry.type !== 'acme') return out
  const own = entry.certificate_source
  const others = [...ctx.sources].filter(([n]) => n !== own).map(([, s]) => s)
  // mod.rs:600-603: "ACME sources must have distinct state_dir paths", and runtime.rs:165-170
  // canonicalizes them: "ACME sources must not alias the same state_dir". So they compare resolved.
  const dir = entry.state_dir
  const shared =
    typeof dir === 'string' && dir !== '' ? others.find((s) => s.type === 'acme' && typeof s.state_dir === 'string' && s.state_dir !== '' && samePath(s.state_dir, dir, ctx.configDir)) : undefined
  if (shared) out.push({ path: 'state_dir', messageKey: msg('cert.stateDirShared'), params: { name: String(shared.certificate_source) } })

  const ch = isObj(entry.challenge) ? entry.challenge : {}
  if (ch.type === 'http01') {
    const taken = others.flatMap((s) => (s.type === 'acme' && isObj(s.challenge) && s.challenge.type === 'http01' ? asList(s.challenge.listen) : [])).map(socket)
    asList(ch.listen).forEach((a, i) => {
      const s = socket(a)
      if (!s) return
      const at = `challenge.listen.${i}`
      const before = asList(ch.listen).slice(0, i).map(socket)
      // mod.rs:617-624: "HTTP-01 listen addresses overlap".
      if ([...taken, ...before].some((t) => t && overlap(s, t))) out.push({ path: at, messageKey: msg('cert.listenOverlap') })
      // mod.rs:625-636 with address.rs:344-359: "HTTP-01 address conflicts with a TCP listener".
      const listener = ctx.servers.find(
        (srv) => tcpAddressed(srv) && serverBinds(srv).some((b) => s.port >= b.from && s.port <= b.to && (!b.ip || unspecified(b.ip) || unspecified(s.ip) || sameIp(b.ip, s.ip))),
      )
      if (listener) out.push({ path: at, messageKey: msg('cert.listenListener'), params: { name: serverName(listener) } })
    })
  }

  const domains = asList(entry.domains)
  for (const server of ctx.servers) {
    const targets: Array<{ sni?: string; target: Obj }> = []
    visitTargets(server.protocol, targets)
    for (const { sni, target } of targets) {
      // mod.rs:684-694: "TLS target SNI is not in certificate_source ACME domains".
      if (sni !== undefined && target.certificate_source === own && !domains.includes(sni)) {
        out.push({ path: 'domains', messageKey: msg('cert.sniUsed'), params: { sni, name: serverName(server) } })
      }
    }
  }

  if (ch.type === 'tls_alpn01') {
    // mod.rs:697-736: an outer TCP TLS target bound to this source for every domain.
    const covered = (domain: string) =>
      ctx.servers.some((s) => {
        const p = s.protocol
        if (!tcpAddressed(s) || !isObj(p) || p.type !== 'tls') return false
        if ((isObj(p.shadowtls_targets) && domain in p.shadowtls_targets) || (isObj(p.reality_targets) && domain in p.reality_targets)) return false
        const { named, fallback } = tlsTargets(p)
        return (named.get(domain) ?? fallback)?.certificate_source === own
      })
    for (const d of domains) {
      if (typeof d === 'string' && !covered(d)) out.push({ path: 'challenge', messageKey: msg('cert.alpnCoverage'), params: { domain: d } })
    }
  }
  return out
}

/** The checks for one `pem` entry: a name and exactly one of `path` and `data` (config/types/groups.rs:501-577). */
export function pemRules(entry: Obj): FieldProblem[] {
  const out: FieldProblem[] = []
  if (entry.pem === '') out.push({ path: 'pem', messageKey: msg('required') })
  const path = 'path' in entry
  const data = 'data' in entry
  // groups.rs:566-577: "NamedPem cannot have both 'path' and 'data' fields", or neither.
  if (path && data) out.push({ path: 'data', messageKey: msg('cert.pemOne') })
  else if (!path && !data) out.push({ path: 'path', messageKey: msg('cert.pemOne') })
  else if (entry[path ? 'path' : 'data'] === '') out.push({ path: path ? 'path' : 'data', messageKey: msg('required') })
  return out
}

/**
 * A TLS target's or `quic_settings`' identity at `base`: a certificate source, or a certificate
 * and its key, never both and never one of the pair (certificates/mod.rs:660-694). With
 * `sources`, an unknown source is flagged too, and with `sni` (a named TLS target's server name;
 * none for the default target) a name outside an ACME source's domains.
 */
export function identityRules(target: Obj, base = '', opts: { sources?: Map<string, Obj>; sni?: string } = {}): FieldProblem[] {
  const source = filled(target.certificate_source)
  const cert = filled(target.cert)
  const key = filled(target.key)
  const at = join(base, 'certificate_source')
  // mod.rs:665-670: "certificate_source cannot be combined with cert/key".
  if (source && (cert || key)) return [{ path: at, messageKey: msg('identityBoth') }]
  // mod.rs:678-683: "TLS/QUIC requires both cert and key, or certificate_source".
  if (!source && !cert && !key) return [{ path: at, messageKey: msg('identityMissing') }]
  if (!source && cert !== key) return [{ path: join(base, cert ? 'key' : 'cert'), messageKey: msg('identityPartial') }]
  if (!source || !opts.sources) return []
  const name = String(target.certificate_source)
  const s = opts.sources.get(name)
  // mod.rs:671-677: "unknown certificate_source reference".
  if (!s) return [{ path: at, messageKey: msg('cert.unknownSource'), params: { name } }]
  // mod.rs:684-694: "TLS target SNI is not in certificate_source ACME domains".
  if (opts.sni !== undefined && s.type === 'acme' && !asList(s.domains).includes(opts.sni)) {
    return [{ path: at, messageKey: msg('cert.sniOutside'), params: { sni: opts.sni, name } }]
  }
  return []
}
