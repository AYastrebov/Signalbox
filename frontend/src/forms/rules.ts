// Cross-field rules a form enforces up front, from specs/research/shoes-config-model.md §8
// (the table is cited per rule) and shoes-protocols.md. The JSON Schema covers shapes; these
// are the checks it can't express. Every rule treats an alias as its canonical key.
import { protocolSpec } from './registry'

/**
 * `path` is for display and for finding a field in a form: segments joined with dots, with a
 * map key written as is. A key such as `example.com` therefore adds dots, so a path can't be
 * split back reliably. Look fields up with the segments the walker already holds, not by
 * parsing this string.
 */
export interface FieldProblem {
  path: string
  messageKey: string
  params?: Record<string, string | number>
}

/** A problem's identity, for dropping duplicates and comparing problems across renders. */
export const problemId = (p: FieldProblem) => `${p.path}|${p.messageKey}|${JSON.stringify(p.params ?? {})}`

type Obj = Record<string, unknown>
export type Transport = 'tcp' | 'quic' | 'udp'

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const present = (v: unknown) => v !== undefined && v !== null
/** The first of a key and its aliases that is set (even to null); order is canonical first. */
const pick = (o: Obj, ...names: string[]) => names.find((n) => n in o)
const join = (...parts: string[]) => parts.filter((p) => p !== '').join('.')
const msg = (key: string) => `forms.problem.${key}`

const TRANSPORTS: Transport[] = ['tcp', 'quic', 'udp']
const HYBRID = new Set(['X25519MLKEM768', 'SecP256r1MLKEM768'])

const protocolType = (entry: Obj): string | undefined => (isObj(entry.protocol) && typeof entry.protocol.type === 'string' ? entry.protocol.type : undefined)

/** The transport a server entry really listens with: what its protocol forces, else the explicit one, else tcp. */
export function effectiveTransport(entry: Obj): Transport {
  const type = protocolType(entry)
  if (type === 'wireguard') return 'udp'
  const forced = type ? protocolSpec(type)?.transport : undefined
  if (forced) return forced
  const explicit = entry.transport
  return TRANSPORTS.includes(explicit as Transport) ? (explicit as Transport) : 'tcp'
}

/** Hybrid-only: a set list whose every group is post-quantum hybrid (config/types/tls.rs:63-85). */
function hybridOnly(groups: unknown): boolean {
  return Array.isArray(groups) && groups.length > 0 && groups.every((g) => typeof g === 'string' && HYBRID.has(g))
}

/** certificate_source XOR (cert AND key) (certificates/mod.rs:645-664). */
function identity(base: string, o: Obj, out: FieldProblem[]) {
  const source = present(o.certificate_source) && o.certificate_source !== ''
  const cert = present(o.cert) && o.cert !== ''
  const key = present(o.key) && o.key !== ''
  if (source && (cert || key)) out.push({ path: join(base, 'certificate_source'), messageKey: msg('identityBoth') })
  else if (!source && !cert && !key) out.push({ path: join(base, 'certificate_source'), messageKey: msg('identityMissing') })
  else if (!source && cert !== key) out.push({ path: join(base, cert ? 'key' : 'cert'), messageKey: msg('identityPartial') })
}

const nativeEncryption = (v: unknown) => typeof v === 'string' && v !== '' && v !== 'none'

const SS2022_BYTES: Record<string, number> = {
  '2022-blake3-aes-128-gcm': 16,
  '2022-blake3-aes-256-gcm': 32,
  '2022-blake3-chacha20-poly1305': 32,
  '2022-blake3-chacha20-ietf-poly1305': 32,
}

function base64Length(s: string): number | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4 !== 0) return null
  try {
    return atob(s).length
  } catch {
    return null
  }
}

/** The protocol object at `base`. */
function protocol(p: unknown, base: string, out: FieldProblem[]) {
  if (!isObj(p)) return
  const type = typeof p.type === 'string' ? p.type : ''
  if (type === 'vless' && p.vision === true && !nativeEncryption(p.decryption)) {
    // validate.rs:1797-1803: VLESS-level vision and encryption_limits require native decryption.
    out.push({ path: join(base, 'vision'), messageKey: msg('visionNeedsEncryption') })
  }
  if (type === 'shadowsocks' || type === 'ss') {
    const bytes = typeof p.cipher === 'string' ? SS2022_BYTES[p.cipher] : undefined
    if (bytes && typeof p.password === 'string' && p.password !== '' && base64Length(p.password) !== bytes) {
      out.push({ path: join(base, 'password'), messageKey: msg('ss2022Key'), params: { bytes } })
    }
  }
  if (type === 'tls') {
    for (const kind of ['tls_targets', 'sni_targets', 'targets'] as const) {
      if (isObj(p[kind])) for (const [name, t] of Object.entries(p[kind])) target(t, join(base, kind, name), false, out)
    }
    if (isObj(p.reality_targets)) for (const [name, t] of Object.entries(p.reality_targets)) target(t, join(base, 'reality_targets', name), true, out)
    const def = pick(p, 'default_tls_target', 'default_target')
    if (def) target(p[def], join(base, def), false, out)
  }
  // Stage 1 walks only `tls` targets, Reality targets and a direct `protocol` child. The websocket
  // targets (`targets`/`target`, aliases of `ws`) and `shadowtls_targets[].protocol` are not walked,
  // so the rules are laxer than shoes for protocols nested there.
  if (type !== 'tls') protocol(p.protocol, join(base, 'protocol'), out)
}

/** A TLS or Reality target: identity, key exchange, Vision, then its inner protocol. */
function target(t: unknown, base: string, isReality: boolean, out: FieldProblem[]) {
  if (!isObj(t)) return
  if (isReality) {
    for (const k of ['private_key', 'dest']) {
      if (typeof t[k] !== 'string' || t[k] === '') out.push({ path: join(base, k), messageKey: msg('required') })
    }
  } else {
    identity(base, t, out)
  }
  const groups = pick(t, 'key_exchange_groups')
  const inner = t.protocol
  if (t.vision === true) {
    if (!isObj(inner) || inner.type !== 'vless') out.push({ path: join(base, 'vision'), messageKey: msg('visionNeedsVless') })
    else if (nativeEncryption(inner.decryption)) out.push({ path: join(base, 'vision'), messageKey: msg('visionOuterWithEncryption') })
    if (groups && hybridOnly(t[groups])) out.push({ path: join(base, groups), messageKey: msg('hybridVision') })
  }
  protocol(inner, join(base, 'protocol'), out)
}

/** The checks for one server entry (the object shoes reads). Returns no problems for a sound entry. */
export function fieldRules(entry: Obj): FieldProblem[] {
  const out: FieldProblem[] = []
  const type = protocolType(entry)
  const wireguard = type === 'wireguard'
  const transport = effectiveTransport(entry)

  // shoes-config-model.md §8 row 1 (config/types/server.rs:237-270): a server needs address, addresses or path.
  if (!wireguard && !['address', 'addresses', 'path'].some((k) => present(entry[k]))) {
    out.push({ path: 'address', messageKey: msg('addressRequired') })
  }
  // Row 4 (validate.rs:1059): udp is WireGuard only. Nothing else is checked against the
  // transport then, or one mistake would raise three problems.
  const badUdp = !wireguard && entry.transport === 'udp'
  if (badUdp) out.push({ path: 'transport', messageKey: msg('udpOnlyWireguard') })
  // Hysteria2 and TUIC need an explicit quic transport (validate.rs:1755-1761). The form
  // always writes `transport` for them; effectiveTransport still says quic so the QUIC
  // fields show for an adopted entry that lacks it.
  const forced = type ? protocolSpec(type)?.transport : undefined
  if (forced && !present(entry.transport)) {
    out.push({ path: 'transport', messageKey: msg('transportRequiredQuic'), params: { protocol: type ?? '' } })
  } else if (forced && entry.transport !== forced) {
    out.push({ path: 'transport', messageKey: msg('forcesQuic'), params: { protocol: type ?? '' } })
  }
  if (!badUdp) {
    // Row 5 (validate.rs:1087).
    if (present(entry.tcp_settings) && transport !== 'tcp') out.push({ path: 'tcp_settings', messageKey: msg('tcpSettingsTcpOnly') })
    // Row 3 (validate.rs:1122).
    if (present(entry.path) && transport !== 'tcp') out.push({ path: 'path', messageKey: msg('pathTcpOnly') })
    // Row 6 (validate.rs:1094-1118).
    if (transport === 'quic' && !isObj(entry.quic_settings)) out.push({ path: 'quic_settings', messageKey: msg('quicSettingsRequired') })
    if (transport !== 'quic' && present(entry.quic_settings)) out.push({ path: 'quic_settings', messageKey: msg('quicSettingsRefused') })
  }
  const quic = entry.quic_settings
  if (isObj(quic) && !badUdp) {
    identity('quic_settings', quic, out)
    // Row 21 (config/types/tls.rs:63-85, validate.rs:1067-1072): TUIC 0-RTT with hybrid-only groups.
    const p = entry.protocol
    if (isObj(p) && p.zero_rtt_handshake === true && hybridOnly(quic.key_exchange_groups)) {
      out.push({ path: 'quic_settings.key_exchange_groups', messageKey: msg('hybridZeroRtt') })
    }
  }
  protocol(entry.protocol, 'protocol', out)
  return out
}
