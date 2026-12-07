// Cross-field rules for exits: inline clients, client groups and chains of exits
// (specs/27-protocol-forms.md, "Stage 3"). Each rule cites where shoes v0.3.7 refuses the case;
// for the client group and member rules see specs/28-shoes-0.3.7.md, "Panel → Exits", where a
// group's members are chains (forms/group-members.ts). Like rules.ts, these are the checks the
// JSON Schema can't express, and an alias counts as its canonical key.
import { apiGroup, CHAINS_KEYS, hasBothSpellings, isChainMember, isPool, MEMBER_KEYS, memberControlName, memberExplicitName, membersKey, PROXIES_KEYS, readMembers, type GroupMember } from './group-members'
import { amneziaRules, phobosRules } from './amnezia'
import { earlyDataRules } from './early-data'
import { clientProtocolSpec } from './registry'
import type { FieldProblem } from './rules'

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const present = (v: unknown) => v !== undefined && v !== null
const join = (...parts: string[]) => parts.filter((p) => p !== '').join('.')
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])
const msg = (key: string) => `forms.problem.${key}`

/** A client protocol's canonical type, through the client aliases (`ws`, `ss`, `noop`, …). */
function typeOf(p: unknown): string {
  if (!isObj(p) || typeof p.type !== 'string') return ''
  return clientProtocolSpec(p.type)?.type ?? p.type
}

const WRAPPERS = new Set(['tls', 'reality', 'shadowtls', 'websocket', 'xhttp'])
const HYBRID = new Set(['X25519MLKEM768', 'SecP256r1MLKEM768'])
const hybridOnly = (groups: unknown) => Array.isArray(groups) && groups.length > 0 && groups.every((g) => typeof g === 'string' && HYBRID.has(g))
/** VlessEncryptionSetting::is_disabled (src/config/types/vless.rs:28-30): empty or `none`. */
const nativeEncryption = (v: unknown) => typeof v === 'string' && v !== '' && v !== 'none'

/** The transport shoes gives a client: explicit, else udp for WireGuard, quic for Hysteria2 and TUIC, else tcp (client.rs:351-359). */
function clientTransport(client: Obj): string {
  if (typeof client.transport === 'string') return client.transport
  const type = typeOf(client.protocol)
  return type === 'wireguard' ? 'udp' : nativeQuic(type) ? 'quic' : 'tcp'
}

/** ClientProxyConfig::is_native_quic (client.rs:604-606): Hysteria2 and TUIC, by canonical type. */
const nativeQuic = (type: string) => type === 'hysteria2' || type === 'tuic'

/** HoppingConfig::parse_ports (quic_client.rs at v0.3.7): ports and `start-end` ranges in 1..65535. */
export function hoppingPortsValid(ports: unknown): boolean {
  if (typeof ports !== 'string') return false
  return ports.split(',').every((part) => {
    const [a, b = a] = part.includes('-') ? [part.slice(0, part.indexOf('-')), part.slice(part.indexOf('-') + 1)] : [part]
    const n = (x: string) => (/^\d+$/.test(x.trim()) ? Number(x.trim()) : NaN)
    const start = n(a)
    const end = n(b)
    return Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end <= 65535 && end >= start
  })
}

/** HoppingConfig::interval: one `interval_secs`, or a min/max pair, each at least 5, max >= min. */
export function hoppingIntervalValid(h: Obj): boolean {
  const num = (k: string) => (present(h[k]) ? h[k] : undefined)
  const [one, min, max] = [num('interval_secs'), num('min_interval_secs'), num('max_interval_secs')]
  const ok = (v: unknown) => typeof v === 'number' && Number.isInteger(v)
  if (one === undefined && min === undefined && max === undefined) return true
  if (one !== undefined && min === undefined && max === undefined) return ok(one) && (one as number) >= 5
  if (one === undefined && min !== undefined && max !== undefined) return ok(min) && ok(max) && (min as number) >= 5 && (max as number) >= (min as number)
  return false
}

/** Uuid::parse_str after the 32-or-36 length check (TuicClientConfig::uuid_bytes). */
const TUIC_UUID = /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

/** Hysteria2ClientConfig::validate and TuicClientConfig::validate (quic_client.rs at v0.3.7). */
function nativeQuicRules(p: Obj, type: string, base: string, out: FieldProblem[]) {
  if (type === 'hysteria2') {
    // http::HeaderValue::from_str: no control characters but tab, and no DEL.
    if (typeof p.password === 'string' && /[\x00-\x08\x0a-\x1f\x7f]/.test(p.password)) out.push({ path: join(base, 'password'), messageKey: msg('exit.hy2Password') })
    // Salamander's 4 bytes: the schema's minLength 4 (characters, never fewer than bytes) covers it.
    const hop = p.hopping
    if (isObj(hop)) {
      if (present(hop.ports) && !hoppingPortsValid(hop.ports)) out.push({ path: join(base, 'hopping', 'ports'), messageKey: msg('exit.hoppingPorts') })
      if (!hoppingIntervalValid(hop)) {
        const key = present(hop.interval_secs) ? 'interval_secs' : present(hop.min_interval_secs) ? 'min_interval_secs' : 'max_interval_secs'
        out.push({ path: join(base, 'hopping', key), messageKey: msg('exit.hoppingInterval') })
      }
    }
  }
  if (type === 'tuic') {
    if (typeof p.uuid === 'string' && p.uuid !== '' && !TUIC_UUID.test(p.uuid)) out.push({ path: join(base, 'uuid'), messageKey: msg('exit.tuicUuid') })
  }
}

/** xhttp::connector::contains (src/xhttp/connector.rs:73-83): XHTTP itself or inside a wrapper. */
function containsXhttp(p: unknown): boolean {
  const type = typeOf(p)
  if (type === 'xhttp') return true
  return isObj(p) && ['tls', 'reality', 'shadowtls', 'websocket'].includes(type) && containsXhttp(p.protocol)
}

/** The host of `host:port`, or null when it is an IP literal (NetLocation::address().hostname()). */
function hostname(address: unknown): string | null {
  if (typeof address !== 'string') return null
  const a = address.trim()
  if (a.startsWith('[')) return null
  const host = a.includes(':') && a.indexOf(':') === a.lastIndexOf(':') ? a.slice(0, a.indexOf(':')) : a
  if (host === '' || host.includes(':') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null
  return host
}

/** Vision on a TLS or Reality client (validate.rs:1522-1547). */
function vision(p: Obj, base: string, out: FieldProblem[]) {
  if (p.vision !== true) return
  const inner = p.protocol
  if (typeOf(inner) !== 'vless') out.push({ path: join(base, 'vision'), messageKey: msg('exit.visionNeedsVless') })
  else if (isObj(inner) && nativeEncryption(inner.encryption)) out.push({ path: join(base, 'vision'), messageKey: msg('exit.visionWithEncryption') })
}

/** A client TLS `cert` and `key` go together (validate.rs:1681-1689 for QUIC, 1824-1830 for TLS). */
function certKey(o: Obj, base: string, out: FieldProblem[]) {
  const cert = present(o.cert) && o.cert !== ''
  const key = present(o.key) && o.key !== ''
  if (cert !== key) out.push({ path: join(base, cert ? 'key' : 'cert'), messageKey: msg('exit.certKeyPair') })
}

/** The client protocol at `base`; `top` when it is the client's own protocol, not inside a wrapper. */
function clientProtocol(p: unknown, base: string, out: FieldProblem[], top: boolean, address: unknown) {
  if (!isObj(p)) return
  const type = typeOf(p)
  if (type === 'vless' && p.vision === true) {
    // validate.rs:1770-1787: VLESS-level vision needs native encryption, and then refuses H2MUX.
    if (!nativeEncryption(p.encryption)) out.push({ path: join(base, 'vision'), messageKey: msg('exit.vlessVisionNeedsEncryption') })
    else if (present(p.h2mux)) out.push({ path: join(base, 'h2mux'), messageKey: msg('exit.vlessVisionH2mux') })
  }
  // validate.rs:1790-1798: Snell refuses the Shadowsocks 2022 ciphers.
  if (type === 'snell' && typeof p.cipher === 'string' && p.cipher.startsWith('2022-')) {
    out.push({ path: join(base, 'cipher'), messageKey: msg('exit.snell2022') })
  }
  if (type === 'tls') {
    vision(p, base, out)
    // TlsKeyExchangeGroups::validate_vision (config/types/tls.rs:66-75, validate.rs:1586-1589).
    if (p.vision === true && hybridOnly(p.key_exchange_groups)) out.push({ path: join(base, 'key_exchange_groups'), messageKey: msg('exit.hybridVision') })
    // client.rs:231-237: key_exchange_groups need ordinary TLS, not the deprecated shadowtls_password.
    if (present(p.shadowtls_password) && present(p.key_exchange_groups)) {
      out.push({ path: join(base, 'key_exchange_groups'), messageKey: msg('exit.kexShadowtls') })
    }
    certKey(p, base, out)
  }
  if (type === 'reality') {
    vision(p, base, out)
    // validate.rs:1808-1813: sni_hostname, else the client address's hostname, which only the
    // client's own protocol gets (inner protocols are validated with no default).
    const sni = typeof p.sni_hostname === 'string' && p.sni_hostname !== ''
    if (!sni && !(top && hostname(address))) out.push({ path: join(base, 'sni_hostname'), messageKey: msg('exit.realitySni') })
  }
  // websocket/early_data.rs:76-170 (validate.rs:1847-1855).
  if (type === 'websocket') earlyDataRules(p, base, false, out)
  if (WRAPPERS.has(type)) {
    const inner = p.protocol
    const innerType = typeOf(inner)
    // validate.rs:1607-1626: direct and WireGuard can't be an inner protocol, and native QUIC
    // isn't a stream protocol at all (quic_client/mod.rs:28-42).
    if (innerType === 'direct' || innerType === 'wireguard' || nativeQuic(innerType)) {
      out.push({ path: join(base, 'protocol', 'type'), messageKey: msg('exit.wrapTopLevel'), params: { protocol: innerType } })
      return
    }
    clientProtocol(inner, join(base, 'protocol'), out, false, address)
  }
}

/** The checks for one inline client at `path` (`client_proxies.0`, or '' for the client itself). */
export function clientRules(client: Obj, path: string): FieldProblem[] {
  const out: FieldProblem[] = []
  const at = (k: string) => join(path, k)
  const type = typeOf(client.protocol)
  const transport = clientTransport(client)
  // client.rs:310-316: address defaults to the unspecified address, which `shoes check` accepts
  // but nothing can connect to. Direct dials the destination itself and needs none.
  if (type !== 'direct' && (!present(client.address) || client.address === '')) out.push({ path: at('address'), messageKey: msg('exit.addressRequired') })
  if (type === 'wireguard') {
    // validate.rs:1643-1653: WireGuard runs over UDP, without TCP or QUIC settings.
    if (transport !== 'udp') out.push({ path: at('transport'), messageKey: msg('exit.wireguardUdp') })
    for (const k of ['tcp_settings', 'quic_settings']) if (present(client[k])) out.push({ path: at(k), messageKey: msg('exit.wireguardUdp') })
    if (isObj(client.protocol)) out.push(...amneziaRules(client.protocol.amnezia, at('protocol.amnezia')), ...phobosRules(client.protocol, at('protocol')))
  } else if (nativeQuic(type)) {
    // quic_client/mod.rs:28-42: "native QUIC clients require transport: quic at hop 0 without TCP
    // settings". quic_settings are its TLS settings, as for any QUIC client.
    const protocol = type === 'hysteria2' ? 'Hysteria2' : 'TUIC'
    if (transport !== 'quic') out.push({ path: at('transport'), messageKey: msg('exit.nativeQuicTransport'), params: { protocol } })
    if (present(client.tcp_settings)) out.push({ path: at('tcp_settings'), messageKey: msg('exit.nativeQuicTransport'), params: { protocol } })
    if (isObj(client.protocol)) nativeQuicRules(client.protocol, type, at('protocol'), out)
  } else {
    // xhttp/connector.rs:105-107: XHTTP refuses udp. Any other client reads udp as tcp
    // (tcp/socket_connector_impl.rs:246), so shoes accepts it and so does the panel.
    if (transport === 'udp' && containsXhttp(client.protocol)) out.push({ path: at('transport'), messageKey: msg('exit.xhttpUdp') })
    // validate.rs:1672-1677.
    if (present(client.tcp_settings) && transport !== 'tcp') out.push({ path: at('tcp_settings'), messageKey: msg('exit.tcpSettingsTcpOnly') })
    // validate.rs:1679-1687.
    if (present(client.quic_settings) && transport !== 'quic') out.push({ path: at('quic_settings'), messageKey: msg('exit.quicSettingsNeedQuic') })
  }
  const quic = client.quic_settings
  if (isObj(quic) && type !== 'wireguard') {
    certKey(quic, at('quic_settings'), out)
    // client.rs:389-417 (validate.rs:1640): QUIC key_exchange_groups need a non-direct QUIC
    // client. A non-QUIC one already has the quic_settings problem above.
    if (present(quic.key_exchange_groups) && type === 'direct' && transport === 'quic') {
      out.push({ path: at('quic_settings.key_exchange_groups'), messageKey: msg('exit.quicKexHop0') })
    }
  }
  clientProtocol(client.protocol, at('protocol'), out, true, client.address)
  return out
}

/**
 * The controller names shoes keeps for itself (src/control/catalog.rs:214-225): no server, TUN,
 * group or inline client may take one ("invalid or duplicate control name: GLOBAL"). The hub
 * always has a controller, so the set always applies.
 */
const RESERVED_NAMES: ReadonlySet<string> = new Set(['DIRECT', 'REJECT', 'GLOBAL'])

/**
 * The name check every entry form runs on a server's or TUN's `name` or a group's `client_group`:
 * shoes' reserved names first, then the names `taken` by other entries. validate.rs:112-120 and
 * :177-190 make `direct` a built-in client group ("client group already exists: direct").
 */
export function nameRules(entry: Obj, group: boolean, taken: readonly string[]): FieldProblem[] {
  const key = group ? 'client_group' : 'name'
  const name = entry[key]
  if (typeof name !== 'string' || !name) return []
  if (RESERVED_NAMES.has(name)) return [{ path: key, messageKey: msg('nameReserved'), params: { name } }]
  if (group && name === 'direct') return [{ path: key, messageKey: msg('exit.directReserved') }]
  return takenNameRules(entry, key, taken)
}

/**
 * An entry's name under `key` that another entry already holds in the same namespace (`taken`).
 * The hub's name check keeps one namespace per key (sidecar names.rs `namespace`): controller
 * names (`name`, `client_group`, inline clients), and rule groups, DNS groups, certificate
 * sources and PEMs each on their own.
 */
export function takenNameRules(entry: Obj, key: string, taken: readonly string[]): FieldProblem[] {
  const name = entry[key]
  return typeof name === 'string' && name !== '' && taken.includes(name) ? [{ path: key, messageKey: msg('nameTaken'), params: { name } }] : []
}

/** A reference to a group by name, and where it sits in the entry. */
interface Ref {
  name: string
  path: string
}

type Walk = (value: unknown, path: string, out: Ref[]) => void

function walkKeys(o: Obj, keys: string[], base: string, out: Ref[], walk: Walk) {
  for (const k of keys) if (k in o) walk(o[k], join(base, k), out)
}

/** A chain, hop, pool or selection value: a string names a group (sidecar names.rs `chain`). */
const chainRefs: Walk = (value, path, out) => {
  if (typeof value === 'string') out.push({ name: value, path })
  else if (Array.isArray(value)) value.forEach((v, i) => chainRefs(v, join(path, String(i)), out))
  else if (isObj(value) && 'chain' in value) walkKeys(value, ['chain'], path, out, chainRefs)
  else if (isObj(value) && 'pool' in value) walkKeys(value, ['pool'], path, out, chainRefs)
  else if (isObj(value) && isObj(value.protocol)) walkKeys(value.protocol, ['peer_client_chain'], join(path, 'protocol'), out, chainRefs)
}

/** Rules: an allow rule's chains; a block rule's are parsed and dropped (rules.rs:264-336). */
const ruleRefs: Walk = (value, path, out) => {
  if (Array.isArray(value)) value.forEach((v, i) => ruleRefs(v, join(path, String(i)), out))
  else if (isObj(value) && value.action !== 'block') {
    walkKeys(value, ['client_proxies', 'client_proxy', 'client_chains', 'client_chain'], path, out, chainRefs)
  }
}

/** DNS servers: only the option form has a `client_chain` (dns.rs). */
const dnsRefs: Walk = (value, path, out) => {
  if (Array.isArray(value)) value.forEach((v, i) => dnsRefs(v, join(path, String(i)), out))
  else if (isObj(value)) walkKeys(value, ['client_chain'], path, out, chainRefs)
}

/** A TLS, ShadowTLS, Reality or WebSocket target (names.rs `target`). */
const targetRefs: Walk = (value, path, out) => {
  if (!isObj(value)) return
  walkKeys(value, ['override_rules', 'override_rule'], path, out, ruleRefs)
  if ('protocol' in value) serverProtocolRefs(value.protocol, join(path, 'protocol'), out)
  if (isObj(value.handshake)) walkKeys(value.handshake, ['client_proxies', 'client_proxy', 'client_chain'], join(path, 'handshake'), out, chainRefs)
  walkKeys(value, ['dest_client_chain'], path, out, chainRefs)
}

const mapRefs = (value: unknown, path: string, out: Ref[]) => {
  if (isObj(value)) for (const [k, v] of Object.entries(value)) targetRefs(v, join(path, k), out)
}

/** A server protocol body (names.rs `server_protocol`). */
const serverProtocolRefs: Walk = (value, path, out) => {
  if (!isObj(value)) return
  const type = value.type
  if (type === 'wireguard') walkKeys(value, ['peer_client_chain'], path, out, chainRefs)
  else if (type === 'xhttp' || type === 'splithttp') serverProtocolRefs(value.protocol, join(path, 'protocol'), out)
  else if (type === 'websocket' || type === 'ws') {
    for (const k of ['targets', 'target']) {
      const v = value[k]
      if (Array.isArray(v)) v.forEach((t, i) => targetRefs(t, join(path, k, String(i)), out))
      else if (k in value) targetRefs(v, join(path, k), out)
    }
  } else if (type === 'tls') {
    for (const k of ['tls_targets', 'sni_targets', 'targets']) mapRefs(value[k], join(path, k), out)
    for (const k of ['default_tls_target', 'default_target']) if (k in value) targetRefs(value[k], join(path, k), out)
    for (const k of ['shadowtls_targets', 'reality_targets']) mapRefs(value[k], join(path, k), out)
  }
}

/**
 * Every place an entry names a group, through the walk shoes uses for inline clients
 * (src/config/client_visit.rs, mirrored by sidecar/src/panel_config/names.rs): a group's members,
 * a rule group's rules, a server's or TUN's rules, nested targets and DNS servers, a DNS group's
 * servers, and every WireGuard `peer_client_chain` on the way.
 */
function refsOf(entry: Obj): Ref[] {
  const out: Ref[] = []
  if ('client_group' in entry) walkKeys(entry, [...MEMBER_KEYS], '', out, chainRefs)
  // A rule-set group's items are expressions, never chains (groups.rs:507-542 at v0.3.7); a
  // remote source's download.client_chain comes with stage B (spec 28 B11).
  else if ('rule_source_group' in entry) return out
  else if ('rule_group' in entry) walkKeys(entry, ['rules', 'rule'], '', out, ruleRefs)
  else if ('dns_group' in entry) walkKeys(entry, ['dns_servers', 'dns_server'], '', out, dnsRefs)
  else {
    walkKeys(entry, ['rules', 'rule'], '', out, ruleRefs)
    if ('protocol' in entry) serverProtocolRefs(entry.protocol, 'protocol', out)
    if (isObj(entry.dns)) walkKeys(entry.dns, ['servers', 'server'], 'dns', out, dnsRefs)
  }
  return out
}

/** Every group name the entry refers to, in walk order (`direct` included, repeats kept). */
export function groupReferences(entry: Obj): string[] {
  return refsOf(entry).map((r) => r.name)
}

/** The keys whose values hold inline clients: chains, pools, group members, hops (names.rs `inline_client_names`). */
const CLIENT_KEYS = new Set(['client_proxies', 'client_proxy', 'client_chains', 'client_chain', 'dest_client_chain', 'peer_client_chain', 'chain', 'pool'])

/** `members`: the value is a client group's members, where a `{name, chain}` names a chain. */
function namedClients(value: unknown, path: string, inChain: boolean, out: Ref[], members = false) {
  if (Array.isArray(value)) value.forEach((v, i) => namedClients(v, join(path, String(i)), inChain, out, members))
  else if (isObj(value) && value.action !== 'block') {
    if (members && 'chain' in value) {
      // A named member chain claims a controller name (catalog.rs:237-243 at v0.3.7).
      if (typeof value.name === 'string') out.push({ name: value.name, path: join(path, 'name') })
      namedClients(value.chain, join(path, 'chain'), true, out)
    } else if (inChain && 'protocol' in value && !('chain' in value) && !('pool' in value)) {
      if (typeof value.name === 'string') out.push({ name: value.name, path: join(path, 'name') })
      if (isObj(value.protocol)) namedClients(value.protocol.peer_client_chain, join(path, 'protocol', 'peer_client_chain'), true, out)
    } else {
      for (const [k, v] of Object.entries(value)) namedClients(v, join(path, k), CLIENT_KEYS.has(k), out)
    }
  }
}

/**
 * The explicit `name` of every inline client in an entry, and where it sits: the walk shoes uses
 * for inline clients (src/config/client_visit.rs, mirrored by names.rs `inline_client_names`).
 * A client is an object with a `protocol` in a chain, pool or member position; a block rule's
 * chains are dropped (rules.rs:264-336). A client group's named member chains are listed too,
 * since they claim a controller name as well (names.rs `member_names`).
 */
export function inlineClientNames(entry: Obj): Array<{ name: string; path: string }> {
  const out: Ref[] = []
  if (!('client_group' in entry)) {
    namedClients(entry, '', false, out)
    return out
  }
  for (const [k, v] of Object.entries(entry)) {
    if ((CHAINS_KEYS as readonly string[]).includes(k)) namedClients(v, k, true, out, true)
    else namedClients(v, k, CLIENT_KEYS.has(k), out)
  }
  return out
}

const DIRECT_CLIENT: Obj = { protocol: { type: 'direct' } }

/**
 * resolve_client_groups_topologically (validate.rs:699-757 at v0.3.7): every inline client a
 * group reaches, through every hop of every member chain, recursively.
 */
function reach(name: string, groups: Map<string, Obj>, seen: Set<string>): Obj[] {
  // validate.rs:115-123: `direct` is built in.
  if (name === 'direct') return [DIRECT_CLIENT]
  const entry = groups.get(name)
  if (!entry || seen.has(name)) return []
  const next = new Set(seen).add(name)
  return readMembers(entry).flatMap((m) => m.hops.flatMap((hop) => hopClients(hop, groups, next)))
}

function selection(member: unknown, groups: Map<string, Obj>, seen: Set<string>): Obj[] {
  if (typeof member === 'string') return reach(member, groups, seen)
  return isObj(member) ? [member] : []
}

/** The inline clients a group name reaches, recursively; a cycle or an unknown name adds none. */
export function expandGroup(name: string, groups: Map<string, Obj>): Obj[] {
  return reach(name, groups, new Set())
}

/** Whether `from` reaches `to` through group references, WireGuard peer chains included. */
function reaches(from: string, to: string, groups: Map<string, Obj>, seen = new Set<string>()): boolean {
  if (from === to) return true
  if (seen.has(from)) return false
  seen.add(from)
  const entry = groups.get(from)
  return !!entry && groupReferences(entry).some((r) => reaches(r, to, groups, seen))
}

/** The clients one hop holds once its groups are expanded (compiler.rs expand at v0.3.7). */
function hopClients(hop: unknown, groups: Map<string, Obj>, seen = new Set<string>()): Obj[] {
  if (isPool(hop)) return asList(hop.pool).flatMap((s) => selection(s, groups, seen))
  return selection(hop, groups, seen)
}

const PROBE_MAX_BYTES = 2048

/** The probe destination policy's IPv4 half (src/control/probes.rs:819-828). */
function forbiddenV4(o: number[]): boolean {
  const [a, b] = o
  return a === 127 || (a === 169 && b === 254) || o.every((x) => x === 0) || (a >= 224 && a <= 239) || o.every((x) => x === 255) || (a === 198 && (b === 18 || b === 19))
}

/** An IPv6 literal as eight 16-bit groups, or null. */
function ipv6Groups(s: string): number[] | null {
  let text = s
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text)
  if (v4) {
    const [, a, b, c, d] = v4.map(Number)
    text = `${text.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const parse = (h: string) => (h === '' ? [] : h.split(':').map((g) => parseInt(g, 16)))
  const head = parse(halves[0])
  const tail = halves.length === 2 ? parse(halves[1]) : []
  const fill = 8 - head.length - tail.length
  if ((halves.length === 1 && fill !== 0) || fill < 0 || [...head, ...tail].some((g) => Number.isNaN(g))) return null
  return [...head, ...Array(fill).fill(0), ...tail]
}

/** probes.rs:819-835, with an IPv4-mapped address read as IPv4 (`to_canonical`). */
function forbiddenHost(host: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (v4) return forbiddenV4(v4.slice(1).map(Number))
  if (!host.startsWith('[')) return false
  const g = ipv6Groups(host.slice(1, -1))
  if (!g) return false
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return forbiddenV4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255])
  const zeros = g.slice(0, 7).every((x) => x === 0)
  return (zeros && (g[7] === 0 || g[7] === 1)) || g[0] >> 8 === 0xff || (g[0] & 0xffc0) === 0xfe80
}

/**
 * A probe URL shoes accepts (ProbeQuery::parse and validate_automatic_target,
 * src/control/probes.rs:196-224): http(s) with a host, no credentials or fragment, at most
 * 2048 bytes, and no IP literal in loopback, link-local, 198.18.0.0/15, unspecified, multicast
 * or broadcast. A hostname is only checked when shoes resolves it.
 */
function probeUrlOk(url: unknown): boolean {
  if (typeof url !== 'string' || new TextEncoder().encode(url).length > PROBE_MAX_BYTES || url.includes('#')) return false
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.hostname === '' || u.username !== '' || u.password !== '') return false
  return !forbiddenHost(u.hostname)
}

const inRange = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi
const URL_TEST_KEYS = ['url', 'interval', 'timeout', 'tolerance', 'lazy']

/**
 * The checks for one `client_group` entry. `groups` maps every client group name, from every
 * source, to its entry; the entry itself may be in it under its old or new name. `taken` holds
 * the controller names other entries claim (servers, TUNs, groups and their inline clients).
 * Members are read as shoes 0.3.7 reads them (forms/group-members.ts): each member's hops are
 * checked as a chain, and inline clients get clientRules too.
 */
export function clientGroupRules(entry: Obj, groups: Map<string, Obj>, taken: string[] = []): FieldProblem[] {
  const out: FieldProblem[] = []
  const kind = typeof entry.type === 'string' ? entry.type : 'round-robin'
  const own = typeof entry.client_group === 'string' ? entry.client_group : ''
  const key = membersKey(entry) ?? 'client_chains'
  const members = readMembers(entry)

  // groups.rs:185-188 at v0.3.7: one spelling or the other.
  if (hasBothSpellings(entry)) {
    const proxies = PROXIES_KEYS.find((k) => k in entry)!
    out.push({ path: proxies, messageKey: msg('exit.membersBothSpellings') })
  }
  // groups.rs:205-219: each type's own fields, refused on the others.
  if (present(entry.default) && kind !== 'selector') out.push({ path: 'default', messageKey: msg('exit.defaultSelectorOnly') })
  for (const k of URL_TEST_KEYS) {
    if (present(entry[k]) && kind !== 'url-test') out.push({ path: k, messageKey: msg('exit.urlTestOnly') })
  }

  if (kind === 'url-test') {
    // groups.rs:220-229 (defaults) and UrlTestConfig::validate, groups.rs:244-262.
    if (!present(entry.url)) out.push({ path: 'url', messageKey: msg('exit.probeUrlRequired') })
    else if (!probeUrlOk(entry.url)) out.push({ path: 'url', messageKey: msg('exit.probeUrl') })
    const interval = entry.interval ?? 300
    const timeout = entry.timeout ?? 5000
    if (!inRange(interval, 1, 86_400)) out.push({ path: 'interval', messageKey: msg('exit.interval') })
    else if (!inRange(timeout, 1, 60_000) || (timeout as number) > (interval as number) * 1000) {
      out.push({ path: 'timeout', messageKey: msg('exit.urlTestTimeout') })
    }
  }

  if (kind === 'selector') {
    // catalog.rs:233-236: a selector member needs an explicit name (explicit_name,
    // groups.rs:72-78): a group, a named inline client or a named chain.
    for (const m of members) if (memberExplicitName(m) === undefined) out.push({ path: m.path, messageKey: msg('exit.selectorMemberName') })
  }
  if (kind === 'selector' || kind === 'url-test') {
    // Nonempty, distinct members by controller name: selector (control/selection.rs:150-170)
    // and URL test (control/url_test.rs:72-77). Round robin allows repeats.
    if (members.length === 0) out.push({ path: key, messageKey: msg('exit.membersEmpty') })
    const seen = new Set<string>()
    for (const m of members) {
      const name = memberControlName(m)
      if (name === undefined) continue
      if (seen.has(name)) out.push({ path: m.path, messageKey: msg('exit.membersDistinct'), params: { name } })
      seen.add(name)
    }
  }
  if (kind === 'selector' && typeof entry.default === 'string') {
    // selection.rs:150-170, with catalog.rs:322-327 mapping `direct` to DIRECT.
    const names = members.map(memberControlName)
    if (!names.includes(entry.default) && !names.includes(apiGroup(entry.default))) {
      out.push({ path: 'default', messageKey: msg('exit.defaultNotMember') })
    }
  }

  // validate.rs:730-737: each member is compiled as a chain of its own, its hops checked by
  // position (compiler.rs:211, composition.rs:63-85). A member's references are checked below.
  for (const m of members) out.push(...memberHopRules(m, groups))

  // validate.rs:699-726 and :865: unknown references, then cycles (Kahn's sort), self-references included.
  for (const ref of refsOf(entry)) {
    if (ref.name === 'direct') continue
    if (ref.name === own) out.push({ path: ref.path, messageKey: msg('exit.selfReference') })
    else if (!groups.has(ref.name)) out.push({ path: ref.path, messageKey: msg('exit.unknownGroup'), params: { name: ref.name } })
    else if (own && reaches(ref.name, own, groups)) out.push({ path: ref.path, messageKey: msg('exit.cycle'), params: { name: ref.name } })
  }

  // catalog.rs:222-283: the group's name, then each named chain's and inline client's, claims a
  // controller name, one namespace with servers, TUNs and other groups ("invalid or duplicate control name").
  const claimed = new Set([...taken, ...(own ? [own] : [])])
  for (const c of inlineClientNames(entry)) {
    if (RESERVED_NAMES.has(c.name)) out.push({ path: c.path, messageKey: msg('nameReserved'), params: { name: c.name } })
    else if (claimed.has(c.name)) out.push({ path: c.path, messageKey: msg('exit.clientNameTaken'), params: { name: c.name } })
    claimed.add(c.name)
  }

  for (const m of members) {
    m.hops.forEach((hop, i) => {
      if (isObj(hop) && !isPool(hop) && !isChainMember(hop)) out.push(...clientRules(hop, m.hopPath(i)))
      if (isPool(hop)) asList(hop.pool).forEach((c, j) => isObj(c) && out.push(...clientRules(c, Array.isArray(hop.pool) ? join(m.hopPath(i), 'pool', String(j)) : join(m.hopPath(i), 'pool'))))
    })
  }
  return out
}

/** One member's hops as a chain: empty, an empty pool, then each hop's position (no reference checks). */
function memberHopRules(m: GroupMember, groups: Map<string, Obj>): FieldProblem[] {
  const out: FieldProblem[] = []
  // A wrapper's `chain: []` doesn't parse (OneOrSome of hops, groups.rs:95-99).
  if (m.hops.length === 0) return [{ path: isChainMember(m.value) ? join(m.path, 'chain') : m.path, messageKey: msg('exit.chainEmpty') }]
  m.hops.forEach((hop, i) => {
    if (isPool(hop) && asList(hop.pool).length === 0) out.push({ path: join(m.hopPath(i), 'pool'), messageKey: msg('exit.chainEmpty') })
  })
  out.push(...positionRules(m.hops.map((hop) => hopClients(hop, groups)), m.hopPath))
  return out
}

/**
 * validate_position (composition.rs:51-85 at v0.3.7, and compiler.rs:237-253 before lowering):
 * past hop 0, no direct, WireGuard, Hysteria2, TUIC or XHTTP over QUIC (H3), and no QUIC key_exchange_groups
 * (client.rs:385-399). A hop's group counts with every client it reaches, every hop of its member
 * chains included: all of them sit at hop 1 or later (plan_ops.rs walk_positions).
 */
function positionRules(expanded: Obj[][], at: (i: number) => string): FieldProblem[] {
  const out: FieldProblem[] = []
  expanded.forEach((clients, i) => {
    if (i === 0) return
    const path = at(i)
    if (clients.some((c) => typeOf(c.protocol) === 'wireguard')) out.push({ path, messageKey: msg('exit.wireguardHop0') })
    if (clients.some((c) => clientTransport(c) === 'quic' && containsXhttp(c.protocol))) out.push({ path, messageKey: msg('exit.xhttpH3Hop0') })
    if (clients.some((c) => typeOf(c.protocol) === 'direct')) out.push({ path, messageKey: msg('exit.directHop0') })
    // quic_client/mod.rs:28-42 (compiler.rs:242): native QUIC clients only at hop 0.
    if (clients.some((c) => nativeQuic(typeOf(c.protocol)))) out.push({ path, messageKey: msg('exit.nativeQuicHop0') })
    if (clients.some((c) => isObj(c.quic_settings) && present(c.quic_settings.key_exchange_groups))) out.push({ path, messageKey: msg('exit.quicKexHop0') })
  })
  return out
}

/**
 * The checks for one chain of exits: `hops` in order, each a group name, `{pool: […]}` or an
 * inline client, at `path` (a rule's `client_chain`). Each named group is expanded to its
 * clients from every source, and a problem lands on the hop that holds the client.
 */
export function chainRules(hops: unknown[], groups: Map<string, Obj>, path: string): FieldProblem[] {
  const out: FieldProblem[] = []
  // The panel is stricter than shoes here. A rule's `client_chain: []` (or null) reads as no
  // chain at all, which is direct (rules.rs:229-238 turns an empty value into the unspecified
  // default), so `shoes check` accepts it; validate.rs:2673's "client_chains cannot be empty" is
  // never reached from a rule. An empty chain editor never means direct, so it is flagged.
  if (hops.length === 0) {
    out.push({ path, messageKey: msg('exit.chainEmpty') })
    return out
  }
  const expanded = hops.map((hop, i) => {
    const at = join(path, String(i))
    // config/compiler.rs:154-159: a hop's group must exist.
    const names = typeof hop === 'string' ? [{ name: hop, path: at }] : isPool(hop) ? asList(hop.pool).flatMap((s, j) => (typeof s === 'string' ? [{ name: s, path: Array.isArray(hop.pool) ? join(at, 'pool', String(j)) : join(at, 'pool') }] : [])) : []
    for (const n of names) {
      if (n.name !== 'direct' && !groups.has(n.name)) out.push({ path: n.path, messageKey: msg('exit.unknownGroup'), params: { name: n.name } })
    }
    // The schema's pool has minItems 1; shoes can't parse an empty one.
    if (isPool(hop) && asList(hop.pool).length === 0) out.push({ path: join(at, 'pool'), messageKey: msg('exit.chainEmpty') })
    return hopClients(hop, groups)
  })
  out.push(...positionRules(expanded, (i) => join(path, String(i))))
  return out
}
