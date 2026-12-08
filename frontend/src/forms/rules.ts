// Cross-field rules a form enforces up front, from specs/research/shoes-config-model.md §8
// (the table is cited per rule) and shoes-protocols.md. The JSON Schema covers shapes; these
// are the checks it can't express. Every rule treats an alias as its canonical key.
import { amneziaRules } from './amnezia'
import { earlyDataRules } from './early-data'
import { identityRules } from './certificate-rules'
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
  /**
   * A field rule's problem can stand for the schema's at a whole object: its own path and every
   * path under `covers` (see withSchema).
   */
  covers?: string
}

/** A problem's identity, for dropping duplicates and comparing problems across renders. */
export const problemId = (p: FieldProblem) => `${p.path}|${p.messageKey}|${JSON.stringify(p.params ?? {})}`

/**
 * A form's field rules with the schema's problems: on a path a field rule flags, the rule wins
 * and the schema's problem there is dropped. The rule says what shoes refuses in the panel's
 * words ("0 isn't allowed: leave it empty for unlimited."); the schema's bound beside it would
 * only repeat it less clearly.
 */
export function withSchema(rules: FieldProblem[], schema: FieldProblem[]): FieldProblem[] {
  const flagged = new Set(rules.map((p) => p.path))
  // An object a rule `covers` failed every branch of a union: the schema's leftovers there (the
  // other branches' required and unknown keys) would only contradict the rule's message.
  const covered = rules.flatMap((p) => (p.covers === undefined ? [] : [p.covers]))
  const under = (path: string) => covered.some((c) => path === c || path.startsWith(`${c}.`))
  return [...rules, ...schema.filter((p) => !flagged.has(p.path) && !under(p.path))]
}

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

/**
 * certificate_source XOR (cert AND key) (certificates/mod.rs:660-683). With the certificate
 * sources, an unknown one and a server name outside an ACME source's domains too (:671-694).
 */
const identity = (base: string, o: Obj, out: FieldProblem[], where: Pick<Where, 'sources'>, sni?: string) =>
  out.push(...identityRules(o, base, { sources: where.sources, sni }))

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

/** Where a protocol sits, for the checks that depend on it. */
interface Where {
  /** The wrapper around it; none at the top level. */
  parent?: 'tls' | 'reality' | 'shadowtls' | 'websocket' | 'xhttp'
  /** The TLS target's ALPN list, for XHTTP right inside it. */
  alpn?: unknown
  /** The listener's transport. */
  transport: Transport
  /** Every certificate source by name, when the page gives them. */
  sources?: Map<string, Obj>
}

const XHTTP_TLS_ALPN: Record<string, string[]> = { auto: ['h2', 'http/1.1'], h1: ['http/1.1'], h2: ['h2'] }
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])

/** XHTTP's HTTP version against where it sits (src/config/types/xhttp.rs:464-648 at v0.3.7). */
function xhttpChecks(p: Obj, base: string, where: Where, out: FieldProblem[]) {
  const version = typeof p.http_version === 'string' ? p.http_version : 'auto'
  const at = join(base, 'http_version')
  if (!where.parent) {
    // Top level: h3 with a QUIC listener, anything but h3 without (xhttp.rs:591-609).
    if (where.transport === 'quic' && version !== 'auto' && version !== 'h3') out.push({ path: at, messageKey: msg('xhttpQuicH3') })
    if (where.transport !== 'quic' && version === 'h3') out.push({ path: at, messageKey: msg('xhttpH3NeedsQuic') })
    return
  }
  if (version === 'h3') {
    out.push({ path: at, messageKey: msg('xhttpH3TopLevel') })
    return
  }
  // Inside Reality: auto or h2 (xhttp.rs:629-635).
  if (where.parent === 'reality' && version !== 'auto' && version !== 'h2') out.push({ path: at, messageKey: msg('xhttpRealityH2') })
  // Inside TLS: the target's ALPN must fit the version (xhttp.rs:464-489).
  if (where.parent === 'tls' && where.alpn !== undefined && where.alpn !== null) {
    const allowed = XHTTP_TLS_ALPN[version] ?? []
    const alpn = asList(where.alpn).map(String)
    if (alpn.some((a) => !allowed.includes(a)) || (alpn.length === 0 && version === 'h2')) {
      out.push({ path: at, messageKey: msg('xhttpAlpn'), params: { alpn: allowed.join(', ') } })
    }
  }
}

/** The protocol object at `base`. */
function protocol(p: unknown, base: string, out: FieldProblem[], where: Where) {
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
  // config/types/server.rs:117-153: non-AEAD VMess is refused.
  if (type === 'vmess' && p.force_aead === false) out.push({ path: join(base, 'force_aead'), messageKey: msg('forceAead') })
  if (type === 'xhttp' || type === 'splithttp') {
    xhttpChecks(p, base, where, out)
    protocol(p.protocol, join(base, 'protocol'), out, { parent: 'xhttp', transport: where.transport, sources: where.sources })
    return
  }
  if (type === 'websocket' || type === 'ws') {
    const key = pick(p, 'targets', 'target')
    if (!key) return
    const value = p[key]
    const list = Array.isArray(value) ? value : [value]
    list.forEach((t, i) => {
      if (!isObj(t)) return
      const at = Array.isArray(value) ? join(base, key, String(i)) : join(base, key)
      earlyDataRules(t, at, true, out)
      protocol(t.protocol, join(at, 'protocol'), out, { parent: 'websocket', transport: where.transport, sources: where.sources })
    })
    return
  }
  if (type === 'tls') {
    const seen = new Map<string, string>()
    // shoes refuses one server name in two kinds of target (validate.rs:1932-2002).
    const claim = (name: string, kind: string, path: string) => {
      const other = seen.get(name)
      if (other) out.push({ path, messageKey: msg('duplicateSni'), params: { name, other } })
      else seen.set(name, kind)
    }
    for (const kind of ['tls_targets', 'sni_targets', 'targets'] as const) {
      if (isObj(p[kind])) {
        for (const [name, t] of Object.entries(p[kind])) {
          claim(name, 'TLS', join(base, kind, name))
          target(t, join(base, kind, name), false, out, where, name)
        }
      }
    }
    if (isObj(p.shadowtls_targets)) {
      for (const [name, t] of Object.entries(p.shadowtls_targets)) {
        claim(name, 'ShadowTLS', join(base, 'shadowtls_targets', name))
        if (isObj(t)) protocol(t.protocol, join(base, 'shadowtls_targets', name, 'protocol'), out, { parent: 'shadowtls', transport: where.transport, sources: where.sources })
      }
    }
    if (isObj(p.reality_targets)) {
      for (const [name, t] of Object.entries(p.reality_targets)) {
        claim(name, 'Reality', join(base, 'reality_targets', name))
        target(t, join(base, 'reality_targets', name), true, out, where)
      }
    }
    const def = pick(p, 'default_tls_target', 'default_target')
    // The default target has no server name of its own: no ACME domain check (mod.rs:684-694).
    if (def) target(p[def], join(base, def), false, out, where)
    return
  }
  protocol(p.protocol, join(base, 'protocol'), out, { transport: where.transport, parent: where.parent, sources: where.sources })
}

/** A TLS or Reality target: identity, key exchange, Vision, then its inner protocol. `sni` is a named TLS target's server name. */
function target(t: unknown, base: string, isReality: boolean, out: FieldProblem[], where: Where, sni?: string) {
  const transport = where.transport
  if (!isObj(t)) return
  if (isReality) {
    for (const k of ['private_key', 'dest']) {
      if (typeof t[k] !== 'string' || t[k] === '') out.push({ path: join(base, k), messageKey: msg('required') })
    }
  } else {
    identity(base, t, out, where, sni)
  }
  const groups = pick(t, 'key_exchange_groups')
  const inner = t.protocol
  if (t.vision === true) {
    if (!isObj(inner) || inner.type !== 'vless') out.push({ path: join(base, 'vision'), messageKey: msg('visionNeedsVless') })
    else if (nativeEncryption(inner.decryption)) out.push({ path: join(base, 'vision'), messageKey: msg('visionOuterWithEncryption') })
    if (groups && hybridOnly(t[groups])) out.push({ path: join(base, groups), messageKey: msg('hybridVision') })
  }
  const alpn = pick(t, 'alpn_protocols', 'alpn_protocol')
  protocol(inner, join(base, 'protocol'), out, { parent: isReality ? 'reality' : 'tls', alpn: alpn ? t[alpn] : undefined, transport, sources: where.sources })
}

/** A literal `ip:port` with a nonzero port: `1.2.3.4:51820` or `[::]:51820`. */
const literalSocket = (v: unknown) => {
  if (typeof v !== 'string') return false
  const m = /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-fA-F:.]+\]):(\d{1,5})$/.exec(v.trim())
  return !!m && Number(m[1]) > 0 && Number(m[1]) < 65536
}

/**
 * A TUN's or WireGuard's `resource_limits`: the TCP memory holds at least four TCP buffers
 * (TunResourceLimits::validate, config/types/tun.rs:79-96). An unset buffer is 128 KiB on both.
 */
function resourceLimitsRules(limits: unknown, base: string, out: FieldProblem[]) {
  if (!isObj(limits) || typeof limits.tcp_memory_bytes !== 'number') return
  const buffer = typeof limits.tcp_buffer_size === 'number' ? limits.tcp_buffer_size : 128 * 1024
  if (limits.tcp_memory_bytes / 4 < buffer) {
    out.push({ path: join(base, 'tcp_memory_bytes'), messageKey: msg('resourceTcpMemoryBuffers'), params: { min: buffer * 4 } })
  }
}

/** WireGuard's listener rules (config/types/wireguard.rs:184-231, :309-417, validate.rs:1203-1242 at v0.3.7). */
function wireguardRules(entry: Obj, shared: boolean, out: FieldProblem[]) {
  const p = isObj(entry.protocol) ? entry.protocol : {}
  const keys = ['address', 'addresses', 'path'].filter((k) => present(entry[k]))
  const chain = present(p.peer_client_chain)
  if (keys.length > 1) out.push({ path: keys[1], messageKey: msg('wireguardOneAddress') })
  else if (keys[0] === 'path') out.push({ path: 'path', messageKey: msg('wireguardAddress') })
  else if (keys.length === 1) {
    const list = asList(entry[keys[0]])
    if (list.length !== 1 || !literalSocket(list[0])) out.push({ path: keys[0], messageKey: msg('wireguardAddress') })
    else if (chain) out.push({ path: keys[0], messageKey: msg('wireguardChainNoAddress') })
  } else if (!chain) out.push({ path: 'address', messageKey: msg('wireguardAddress') })
  if (present(entry.transport) && entry.transport !== 'udp') out.push({ path: 'transport', messageKey: msg('wireguardUdp') })
  for (const k of ['tcp_settings', 'quic_settings']) if (present(entry[k])) out.push({ path: k, messageKey: msg('wireguardUdp') })
  // Explicit, nonempty rules: WireGuard has no implicit allow-all.
  const rules = pick(entry, 'rules', 'rule')
  const value = rules ? entry[rules] : undefined
  if (!present(value) || (Array.isArray(value) && value.length === 0)) out.push({ path: rules ?? 'rules', messageKey: msg('wireguardRules') })
  // Users' peers are the hub's to add (spec 31).
  if (!shared && Array.isArray(p.peers) && p.peers.length === 0) out.push({ path: 'protocol.peers', messageKey: msg('wireguardPeers') })
  if (Array.isArray(p.addresses) && p.addresses.length === 0) out.push({ path: 'protocol.addresses', messageKey: msg('wireguardAddresses') })
  if (typeof p.mtu === 'number' && (p.mtu < 1280 || p.mtu > 1420)) out.push({ path: 'protocol.mtu', messageKey: msg('wireguardMtu') })
  resourceLimitsRules(p.resource_limits, 'protocol.resource_limits', out)
  out.push(...amneziaRules(p.amnezia, 'protocol.amnezia'))
  // shoes has no Phobos server (wireguard.rs:273 at panel-0.3.8-2).
  if (present(p.phobos)) out.push({ path: 'protocol.phobos', messageKey: msg('amnezia.phobosServer') })
  if (chain && present(p.bind_interface)) out.push({ path: 'protocol.bind_interface', messageKey: msg('wireguardChainBind') })
  if (Array.isArray(p.peers)) {
    p.peers.forEach((peer, i) => {
      if (!isObj(peer)) return
      if (chain && !present(peer.endpoint)) out.push({ path: `protocol.peers.${i}.endpoint`, messageKey: msg('wireguardChainEndpoint') })
      if (chain && !(typeof peer.persistent_keepalive === 'number' && peer.persistent_keepalive > 0)) {
        out.push({ path: `protocol.peers.${i}.persistent_keepalive`, messageKey: msg('wireguardChainKeepalive') })
      }
      if (Array.isArray(peer.allowed_ips) && peer.allowed_ips.length === 0) out.push({ path: `protocol.peers.${i}.allowed_ips`, messageKey: msg('required') })
    })
  }
  // At most one address per family (wireguard.rs:347-365).
  const families = new Set<boolean>()
  for (const a of asList(p.addresses)) {
    const v4 = /^\d{1,3}(\.\d{1,3}){3}(\/\d+)?$/.test(String(a).trim())
    if (families.has(v4)) {
      out.push({ path: 'protocol.addresses', messageKey: msg('wireguardFamilies') })
      break
    }
    families.add(v4)
  }
}

/**
 * The checks for one server entry (the object shoes reads). Returns no problems for a sound entry.
 * With `sources` (every certificate source by name), identities naming one are checked against it.
 * `shared` is a listener shared with users, which needs no clients of its own.
 */
export function fieldRules(entry: Obj, opts: { sources?: Map<string, Obj>; shared?: boolean } = {}): FieldProblem[] {
  const out: FieldProblem[] = []
  const type = protocolType(entry)
  const wireguard = type === 'wireguard'
  const transport = effectiveTransport(entry)

  // shoes-config-model.md §8 row 1 (config/types/server.rs:241-273 at v0.3.7): a server needs address, addresses or path.
  if (wireguard) wireguardRules(entry, !!opts.shared, out)
  else if (!['address', 'addresses', 'path'].some((k) => present(entry[k]))) {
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
  if (!badUdp && !wireguard) {
    // Row 5 (validate.rs:1087).
    if (present(entry.tcp_settings) && transport !== 'tcp') out.push({ path: 'tcp_settings', messageKey: msg('tcpSettingsTcpOnly') })
    // Row 3 (validate.rs:1122).
    if (present(entry.path) && transport !== 'tcp') out.push({ path: 'path', messageKey: msg('pathTcpOnly') })
    // Row 6 (validate.rs:1094-1118).
    if (transport === 'quic' && !isObj(entry.quic_settings)) out.push({ path: 'quic_settings', messageKey: msg('quicSettingsRequired') })
    if (transport !== 'quic' && present(entry.quic_settings)) out.push({ path: 'quic_settings', messageKey: msg('quicSettingsRefused') })
  }
  const quic = entry.quic_settings
  if (isObj(quic) && !badUdp && !wireguard) {
    identity('quic_settings', quic, out, opts)
    // Row 21 (config/types/tls.rs:63-85, validate.rs:1067-1072): TUIC 0-RTT with hybrid-only groups.
    const p = entry.protocol
    if (isObj(p) && p.zero_rtt_handshake === true && hybridOnly(quic.key_exchange_groups)) {
      out.push({ path: 'quic_settings.key_exchange_groups', messageKey: msg('hybridZeroRtt') })
    }
  }
  if (isObj(quic) && transport === 'quic' && !badUdp) {
    // validate.rs:1050-1058: a QUIC XHTTP listener's ALPN is h3.
    const p = entry.protocol
    const alpn = pick(quic, 'alpn_protocols', 'alpn_protocol')
    const list = alpn ? asList(quic[alpn]).map(String) : null
    if (isObj(p) && (p.type === 'xhttp' || p.type === 'splithttp') && list && !(list.length === 1 && list[0] === 'h3')) {
      out.push({ path: `quic_settings.${alpn}`, messageKey: msg('xhttpQuicAlpn') })
    }
  }
  protocol(entry.protocol, 'protocol', out, { transport, sources: opts.sources })
  return out
}

/** The checks for one TUN entry (resolve_tun_config, src/config/validate.rs:2559-2617 at v0.3.7, for Linux). */
export function tunRules(entry: Obj): FieldProblem[] {
  const out: FieldProblem[] = []
  const fd = present(entry.device_fd)
  if (!fd && entry.auto_route !== true) {
    // Linux needs a device name and an address unless the app hands over a device or shoes
    // manages the TUN (`auto_route`, validate.rs:2589-2597).
    for (const k of ['device_name', 'address']) {
      if (typeof entry[k] !== 'string' || entry[k] === '') out.push({ path: k, messageKey: msg('tunDeviceRequired') })
    }
  }
  // ICMP defaults on, and needs TCP.
  if (entry.tcp_enabled === false && entry.icmp_enabled !== false) out.push({ path: 'icmp_enabled', messageKey: msg('tunIcmpNeedsTcp') })
  if (entry.segmentation_offload === true && (fd || entry.packet_information === true)) {
    out.push({ path: 'segmentation_offload', messageKey: msg('tunOffload') })
  }
  resourceLimitsRules(entry.resource_limits, 'resource_limits', out)
  return out
}
