import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import en from '../../i18n/locales/en/forms.json'
import ru from '../../i18n/locales/ru/forms.json'
import { effectiveTransport, fieldRules, tunRules, withSchema, type FieldProblem } from '../rules'
import { SCHEMA_MESSAGE_KEYS } from '../validate'

type E = Record<string, unknown>
const cert = { cert: 'c.pem', key: 'k.pem' }
const trojan: E = { type: 'trojan', password: 'p' }
const keys = (entry: E) => fieldRules(entry).map((p: FieldProblem) => `${p.path}:${p.messageKey}`)
const has = (entry: E, path: string, key: string) => expect(keys(entry)).toContain(`${path}:forms.problem.${key}`)
const clean = (entry: E) => expect(fieldRules(entry)).toEqual([])
const tlsListener = (target: E, kind = 'tls_targets', extra: E = {}): E => ({
  address: '0.0.0.0:443',
  protocol: { type: 'tls', [kind]: { 'example.com': target }, ...extra },
})
const vless = (extra: E = {}): E => ({ type: 'vless', user_id: 'u', ...extra })
const reality = (extra: E = {}): E => ({
  private_key: 'k', dest: 'www.google.com:443', short_ids: ['ab'], protocol: vless(), ...extra,
})

describe('listener rules (shoes-config-model.md §8)', () => {
  it('row 1: needs address, addresses or path unless WireGuard (config/types/server.rs:237-270)', () => {
    has({ protocol: trojan }, 'address', 'addressRequired')
    clean({ address: '0.0.0.0:443', protocol: trojan })
    clean({ addresses: ['0.0.0.0:443'], protocol: trojan })
    clean({ path: '/run/s.sock', protocol: trojan })
    expect(keys({ protocol: { type: 'wireguard' } })).not.toContain('address:forms.problem.addressRequired')
  })

  it('row 4: transport udp is refused for non-WireGuard (validate.rs:1059)', () => {
    has({ address: 'a:1', transport: 'udp', protocol: trojan }, 'transport', 'udpOnlyWireguard')
    expect(keys({ address: 'a:1', transport: 'udp', protocol: { type: 'wireguard' } })).not.toContain('transport:forms.problem.udpOnlyWireguard')
  })

  it('row 6: quic_settings is required with quic and refused otherwise (validate.rs:1094-1118)', () => {
    has({ address: 'a:1', transport: 'quic', protocol: trojan }, 'quic_settings', 'quicSettingsRequired')
    has({ address: 'a:1', transport: 'quic', quic_settings: null, protocol: trojan }, 'quic_settings', 'quicSettingsRequired')
    has({ address: 'a:1', quic_settings: cert, protocol: trojan }, 'quic_settings', 'quicSettingsRefused')
    has({ address: 'a:1', transport: 'tcp', quic_settings: cert, protocol: trojan }, 'quic_settings', 'quicSettingsRefused')
    clean({ address: 'a:1', transport: 'quic', quic_settings: cert, protocol: trojan })
    clean({ address: 'a:1', quic_settings: null, protocol: trojan })
  })

  it('row 6 with a protocol that forces quic: required without an explicit transport', () => {
    has({ address: 'a:1', protocol: { type: 'hysteria2', password: 'p' } }, 'quic_settings', 'quicSettingsRequired')
    clean({ address: 'a:1', transport: 'quic', quic_settings: cert, protocol: { type: 'tuicv5', uuid: 'u', password: 'p' } })
  })

  it('row 5: tcp_settings only with tcp (validate.rs:1087)', () => {
    has({ address: 'a:1', transport: 'quic', quic_settings: cert, tcp_settings: { no_delay: true }, protocol: trojan }, 'tcp_settings', 'tcpSettingsTcpOnly')
    has({ address: 'a:1', tcp_settings: { no_delay: true }, protocol: { type: 'hysteria2' } }, 'tcp_settings', 'tcpSettingsTcpOnly')
    clean({ address: 'a:1', tcp_settings: { no_delay: true }, protocol: trojan })
    clean({ address: 'a:1', tcp_settings: null, protocol: { type: 'trojan', password: 'p' } })
  })

  it('row 3: path only with tcp (validate.rs:1122)', () => {
    has({ path: '/s', transport: 'quic', quic_settings: cert, protocol: trojan }, 'path', 'pathTcpOnly')
    clean({ path: '/s', protocol: trojan })
  })

  it('validate.rs:1755-1761: Hysteria2 and TUIC need an explicit quic transport', () => {
    for (const type of ['hysteria2', 'tuic', 'tuicv5']) {
      has({ address: 'a:1', transport: 'tcp', quic_settings: cert, protocol: { type } }, 'transport', 'forcesQuic')
    }
    expect(keys({ address: 'a:1', transport: 'quic', quic_settings: cert, protocol: { type: 'hysteria2' } })).not.toContain('transport:forms.problem.forcesQuic')
  })

  it('a Hysteria2 or TUIC listener without a transport is flagged (it is not a default in 0.3.7)', () => {
    for (const type of ['hysteria2', 'tuic', 'tuicv5']) {
      has({ address: 'a:1', quic_settings: cert, protocol: { type } }, 'transport', 'transportRequiredQuic')
    }
    clean({ address: 'a:1', transport: 'quic', quic_settings: cert, protocol: { type: 'hysteria2' } })
  })

  it('transport udp on a non-WireGuard listener raises only the udp problem', () => {
    expect(keys({ address: 'a:1', transport: 'udp', tcp_settings: {}, quic_settings: cert, path: '/s', protocol: trojan })).toEqual([
      'transport:forms.problem.udpOnlyWireguard',
    ])
  })

  it('WireGuard listeners (udp) refuse tcp_settings and quic_settings', () => {
    const wg = { address: '0.0.0.0:51820', rules: 'allow-all-direct', protocol: { type: 'wireguard' } }
    clean(wg)
    has({ ...wg, tcp_settings: {} }, 'tcp_settings', 'wireguardUdp')
    has({ ...wg, quic_settings: cert }, 'quic_settings', 'wireguardUdp')
  })

  it('row 9: TLS/QUIC identity is certificate_source XOR (cert AND key) (certificates/mod.rs:645-664)', () => {
    has({ address: 'a:1', transport: 'quic', quic_settings: {}, protocol: trojan }, 'quic_settings.certificate_source', 'identityMissing')
    has({ address: 'a:1', transport: 'quic', quic_settings: { certificate_source: 'x', ...cert }, protocol: trojan }, 'quic_settings.certificate_source', 'identityBoth')
    has({ address: 'a:1', transport: 'quic', quic_settings: { cert: 'c' }, protocol: trojan }, 'quic_settings.key', 'identityPartial')
    has({ address: 'a:1', transport: 'quic', quic_settings: { key: 'k' }, protocol: trojan }, 'quic_settings.cert', 'identityPartial')
    clean({ address: 'a:1', transport: 'quic', quic_settings: { certificate_source: 'x' }, protocol: trojan })
    has(tlsListener({ protocol: trojan }), 'protocol.tls_targets.example.com.certificate_source', 'identityMissing')
    has(tlsListener({ ...cert, certificate_source: 'x', protocol: trojan }, 'sni_targets'), 'protocol.sni_targets.example.com.certificate_source', 'identityBoth')
    has(tlsListener({ ...cert, protocol: trojan }, 'tls_targets', { default_target: { protocol: trojan } }), 'protocol.default_target.certificate_source', 'identityMissing')
    clean(tlsListener({ ...cert, protocol: trojan }))
    has(tlsListener({ ...cert, protocol: trojan }, 'tls_targets', { default_tls_target: { protocol: trojan } }), 'protocol.default_tls_target.certificate_source', 'identityMissing')
  })

  it('row 21: a hybrid-only key_exchange_groups excludes vision and zero_rtt (config/types/tls.rs:63-85, validate.rs:1067-1072)', () => {
    const hybrid = ['X25519MLKEM768', 'SecP256r1MLKEM768']
    has(tlsListener({ ...cert, key_exchange_groups: hybrid, vision: true, protocol: vless() }), 'protocol.tls_targets.example.com.key_exchange_groups', 'hybridVision')
    clean(tlsListener({ ...cert, key_exchange_groups: [...hybrid, 'X25519'], vision: true, protocol: vless() }))
    clean(tlsListener({ ...cert, key_exchange_groups: hybrid, protocol: vless() }))
    has({ address: 'a:1', transport: 'quic', quic_settings: { ...cert, key_exchange_groups: hybrid }, protocol: { type: 'tuic', uuid: 'u', password: 'p', zero_rtt_handshake: true } },
      'quic_settings.key_exchange_groups', 'hybridZeroRtt')
    clean({ address: 'a:1', transport: 'quic', quic_settings: { ...cert, key_exchange_groups: hybrid }, protocol: { type: 'tuic', uuid: 'u', password: 'p' } })
  })
})

describe('vision (shoes-protocols.md §8 and §18, validate.rs:1797-1803, validate_server_vision at 1648-1667)', () => {
  it('VLESS-level vision needs native decryption', () => {
    const entry = (p: E): E => ({ address: 'a:1', protocol: p })
    has(entry(vless({ vision: true })), 'protocol.vision', 'visionNeedsEncryption')
    has(entry(vless({ vision: true, decryption: 'none' })), 'protocol.vision', 'visionNeedsEncryption')
    has(entry(vless({ vision: true, decryption: '' })), 'protocol.vision', 'visionNeedsEncryption')
    clean(entry(vless({ vision: true, decryption: 'mlkem768x25519plus.native.0rtt.abc' })))
    clean(entry(vless({ vision: false })))
    // The same inside a target reached through an alias key.
    has(tlsListener({ ...cert, protocol: vless({ vision: true }) }, 'sni_targets'), 'protocol.sni_targets.example.com.protocol.vision', 'visionNeedsEncryption')
  })

  it('TLS and Reality vision need VLESS as the immediate inner protocol', () => {
    has(tlsListener({ ...cert, vision: true, protocol: trojan }), 'protocol.tls_targets.example.com.vision', 'visionNeedsVless')
    has(tlsListener(reality({ vision: true, protocol: trojan }), 'reality_targets'), 'protocol.reality_targets.example.com.vision', 'visionNeedsVless')
    clean(tlsListener({ ...cert, vision: true, protocol: vless() }))
    clean(tlsListener(reality({ vision: true }), 'reality_targets'))
    clean(tlsListener(reality({ vision: false, protocol: trojan }), 'reality_targets'))
  })

  it('outer vision cannot combine with native decryption', () => {
    has(tlsListener(reality({ vision: true, protocol: vless({ decryption: 'x.native.abc' }) }), 'reality_targets'),
      'protocol.reality_targets.example.com.vision', 'visionOuterWithEncryption')
  })
})

describe('Reality targets', () => {
  it('a map key that contains dots stays one segment as written (display-only path)', () => {
    has(tlsListener(reality({ private_key: '' }), 'reality_targets'), 'protocol.reality_targets.example.com.private_key', 'required')
    has(tlsListener(reality({ dest: undefined }), 'reality_targets'), 'protocol.reality_targets.example.com.dest', 'required')
  })
})

describe('Shadowsocks 2022 (shoes-protocols.md §6)', () => {
  const b64 = (n: number) => Buffer.alloc(n, 7).toString('base64')
  const ss = (cipher: string, password: string): E => ({ address: 'a:1', protocol: { type: 'ss', cipher, password } })
  it('aes-128 needs 16 bytes; aes-256 and chacha20 need 32', () => {
    clean(ss('2022-blake3-aes-128-gcm', b64(16)))
    clean(ss('2022-blake3-aes-256-gcm', b64(32)))
    clean(ss('2022-blake3-chacha20-poly1305', b64(32)))
    clean(ss('2022-blake3-chacha20-ietf-poly1305', b64(32)))
    has(ss('2022-blake3-chacha20-ietf-poly1305', b64(16)), 'protocol.password', 'ss2022Key')
    has(ss('2022-blake3-aes-128-gcm', b64(32)), 'protocol.password', 'ss2022Key')
    has(ss('2022-blake3-aes-256-gcm', b64(16)), 'protocol.password', 'ss2022Key')
    has(ss('2022-blake3-chacha20-poly1305', 'not base64!'), 'protocol.password', 'ss2022Key')
    has(ss('2022-blake3-aes-256-gcm', `${b64(32)}:${b64(32)}`), 'protocol.password', 'ss2022Key')
  })
  it('leaves AEAD ciphers and empty passwords to the schema', () => {
    clean(ss('aes-128-gcm', 'anything'))
    clean(ss('2022-blake3-aes-128-gcm', ''))
  })
  it('works inside a TLS target', () => {
    has(tlsListener({ ...cert, protocol: { type: 'shadowsocks', cipher: '2022-blake3-aes-128-gcm', password: 'x' } }),
      'protocol.tls_targets.example.com.protocol.password', 'ss2022Key')
  })
})

describe('effectiveTransport', () => {
  it('is the explicit transport, or what the protocol forces, or tcp', () => {
    expect(effectiveTransport({ protocol: trojan })).toBe('tcp')
    expect(effectiveTransport({ transport: 'quic', protocol: trojan })).toBe('quic')
    expect(effectiveTransport({ protocol: { type: 'hysteria2' } })).toBe('quic')
    expect(effectiveTransport({ protocol: { type: 'tuicv5' } })).toBe('quic')
    expect(effectiveTransport({ protocol: { type: 'wireguard' } })).toBe('udp')
    expect(effectiveTransport({})).toBe('tcp')
  })
})

describe('stage 2 protocols and wrappers', () => {
  const wg = (extra: E = {}, protocol: E = {}): E => ({
    address: '0.0.0.0:51820',
    rules: 'allow-all-direct',
    protocol: { type: 'wireguard', private_key: 'k', addresses: ['10.0.0.1/24'], peers: [{ public_key: 'p', allowed_ips: ['10.0.0.2/32'] }], ...protocol },
    ...extra,
  })

  it('WireGuard: one literal UDP address, explicit rules, no TCP or QUIC settings (wireguard.rs:182-330, validate.rs:1002-1035)', () => {
    clean(wg())
    has(wg({ rules: undefined }), 'rules', 'wireguardRules')
    has(wg({ rules: [] }), 'rules', 'wireguardRules')
    has(wg({ address: '0.0.0.0:51820-51830' }), 'address', 'wireguardAddress')
    has(wg({ address: 'vpn.example.com:51820' }), 'address', 'wireguardAddress')
    has(wg({ address: ['0.0.0.0:1', '[::]:1'] }), 'address', 'wireguardAddress')
    has(wg({ address: '0.0.0.0:0' }), 'address', 'wireguardAddress')
    clean(wg({ address: '[::]:51820' }))
    has(wg({ addresses: '0.0.0.0:2' }), 'addresses', 'wireguardOneAddress')
    has(wg({ transport: 'tcp' }), 'transport', 'wireguardUdp')
    has(wg({ tcp_settings: { no_delay: true } }), 'tcp_settings', 'wireguardUdp')
    expect(keys(wg({ tcp_settings: {} }))).not.toContain('tcp_settings:forms.problem.tcpSettingsTcpOnly')
    has(wg({}, { mtu: 1500 }), 'protocol.mtu', 'wireguardMtu')
    // A 128 KiB buffer by default, as on a TUN: 512 KiB of memory holds four.
    expect(keys(wg({}, { resource_limits: { tcp_memory_bytes: 524288 } }))).not.toContain('protocol.resource_limits.tcp_memory_bytes:forms.problem.resourceTcpMemoryBuffers')
    has(wg({}, { resource_limits: { tcp_memory_bytes: 524287 } }), 'protocol.resource_limits.tcp_memory_bytes', 'resourceTcpMemoryBuffers')
    has(wg({}, { peers: [] }), 'protocol.peers', 'wireguardPeers')
    expect(fieldRules(wg({}, { peers: [] }), { shared: true })).toEqual([])
    has(wg({}, { addresses: ['10.0.0.1/24', '10.1.0.1/24'] }), 'protocol.addresses', 'wireguardFamilies')
    clean(wg({}, { addresses: ['10.0.0.1/24', 'fd00::1/64'] }))
  })

  it('WireGuard over a peer chain: no address, every peer an endpoint and a keepalive', () => {
    const chain = { peer_client_chain: 'upstream', peers: [{ public_key: 'p', allowed_ips: ['10.0.0.2/32'], endpoint: 'h:1', persistent_keepalive: 25 }] }
    clean(wg({ address: undefined }, chain))
    has(wg({}, chain), 'address', 'wireguardChainNoAddress')
    has(wg({ address: undefined }, { ...chain, peers: [{ public_key: 'p', allowed_ips: ['x'] }] }), 'protocol.peers.0.endpoint', 'wireguardChainEndpoint')
    has(wg({ address: undefined }, { ...chain, peers: [{ public_key: 'p', allowed_ips: ['x'], endpoint: 'h:1' }] }), 'protocol.peers.0.persistent_keepalive', 'wireguardChainKeepalive')
    has(wg({ address: undefined }, { ...chain, bind_interface: 'eth0' }), 'protocol.bind_interface', 'wireguardChainBind')
    has(wg({ address: undefined }), 'address', 'wireguardAddress')
  })

  it('VMess refuses force_aead: false (server.rs:117-153)', () => {
    has({ address: 'a:1', protocol: { type: 'vmess', cipher: 'any', user_id: 'u', force_aead: false } }, 'protocol.force_aead', 'forceAead')
    clean({ address: 'a:1', protocol: { type: 'vmess', cipher: 'any', user_id: 'u', force_aead: true } })
  })

  it('XHTTP: its HTTP version against where it sits (xhttp.rs:446-575, validate.rs:1050-1058)', () => {
    const x = (extra: E = {}): E => ({ type: 'xhttp', path: '/x', protocol: vless(), ...extra })
    clean({ address: 'a:1', protocol: x() })
    has({ address: 'a:1', protocol: x({ http_version: 'h3' }) }, 'protocol.http_version', 'xhttpH3NeedsQuic')
    const quic = (alpn?: unknown, version = 'h3'): E => ({ address: 'a:1', transport: 'quic', quic_settings: { ...cert, ...(alpn ? { alpn_protocols: alpn } : {}) }, protocol: x({ http_version: version }) })
    clean(quic())
    clean(quic(['h3']))
    has(quic(['h2']), 'quic_settings.alpn_protocols', 'xhttpQuicAlpn')
    has(quic(undefined, 'h2'), 'protocol.http_version', 'xhttpQuicH3')
    has(tlsListener({ ...cert, protocol: x({ http_version: 'h3' }) }), 'protocol.tls_targets.example.com.protocol.http_version', 'xhttpH3TopLevel')
    has(tlsListener({ ...cert, alpn_protocols: ['http/1.1'], protocol: x({ http_version: 'h2' }) }), 'protocol.tls_targets.example.com.protocol.http_version', 'xhttpAlpn')
    clean(tlsListener({ ...cert, alpn_protocols: ['h2'], protocol: x({ http_version: 'h2' }) }))
    clean(tlsListener({ ...cert, alpn_protocols: ['h2', 'http/1.1'], protocol: x() }))
    has(tlsListener(reality({ protocol: x({ http_version: 'h1' }) }), 'reality_targets'), 'protocol.reality_targets.example.com.protocol.http_version', 'xhttpRealityH2')
    // The protocol inside XHTTP is checked too.
    has({ address: 'a:1', protocol: x({ protocol: vless({ vision: true }) }) }, 'protocol.protocol.vision', 'visionNeedsEncryption')
  })

  it('walks WebSocket targets, single or listed, and ShadowTLS targets', () => {
    const bad = vless({ vision: true })
    has({ address: 'a:1', protocol: { type: 'ws', targets: [{ protocol: vless() }, { protocol: bad }] } }, 'protocol.targets.1.protocol.vision', 'visionNeedsEncryption')
    has({ address: 'a:1', protocol: { type: 'websocket', target: { protocol: bad } } }, 'protocol.target.protocol.vision', 'visionNeedsEncryption')
    has(
      { address: 'a:1', protocol: { type: 'tls', shadowtls_targets: { 'example.com': { password: 'p', handshake: { address: 'example.com:443' }, protocol: bad } } } },
      'protocol.shadowtls_targets.example.com.protocol.vision',
      'visionNeedsEncryption',
    )
  })

  it('refuses one server name in two kinds of target (validate.rs:1932-2002)', () => {
    const entry = tlsListener({ ...cert, protocol: trojan }, 'tls_targets', {
      shadowtls_targets: { 'example.com': { password: 'p', handshake: { address: 'example.com:443' }, protocol: trojan } },
    })
    has(entry, 'protocol.shadowtls_targets.example.com', 'duplicateSni')
    has(tlsListener({ ...cert, protocol: trojan }, 'tls_targets', { reality_targets: { 'example.com': reality() } }), 'protocol.reality_targets.example.com', 'duplicateSni')
  })
})

describe('TUN rules (resolve_tun_config, validate.rs:2559-2617 at v0.3.7)', () => {
  const tunKeys = (entry: E) => tunRules(entry).map((p: FieldProblem) => `${p.path}:${p.messageKey}`)

  it('needs a device name and an address unless a device_fd is handed over or auto_route is on', () => {
    expect(tunKeys({})).toEqual(['device_name:forms.problem.tunDeviceRequired', 'address:forms.problem.tunDeviceRequired'])
    expect(tunKeys({ device_name: 'tun0', address: '10.0.0.1/24' })).toEqual([])
    expect(tunKeys({ device_fd: 3 })).toEqual([])
    expect(tunKeys({ auto_route: true })).toEqual([])
    expect(tunKeys({ auto_route: false })).toHaveLength(2)
  })

  it('needs TCP memory for four TCP buffers, 128 KiB each by default', () => {
    const tun = (limits: E) => tunKeys({ device_fd: 3, resource_limits: limits })
    const problem = 'resource_limits.tcp_memory_bytes:forms.problem.resourceTcpMemoryBuffers'
    expect(tun({ tcp_memory_bytes: 524288 })).toEqual([])
    expect(tun({ tcp_memory_bytes: 131072 })).toEqual([problem])
    expect(tun({ tcp_memory_bytes: 131072, tcp_buffer_size: 32768 })).toEqual([])
    expect(tunRules({ device_fd: 3, resource_limits: { tcp_memory_bytes: 131072 } })[0].params).toEqual({ min: 524288 })
    expect(tun({ max_tcp_connections: 9 })).toEqual([])
  })
})

describe('aliases', () => {
  it('treat an alias as its canonical key', () => {
    clean({ addresses: 'a:1', protocol: trojan })
    has({ addresses: 'a:1', transport: 'quic', protocol: trojan }, 'quic_settings', 'quicSettingsRequired')
  })
})

describe('problem messages', () => {
  it('every key the rules and the validator emit has English and Russian text', () => {
    const src = ['../rules.ts', '../validate.ts'].map((f) => readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n')
    const ids = [...src.matchAll(/msg\('([A-Za-z0-9.]+)'\)|forms\.problem\.(?:schema\.)?([A-Za-z0-9]+)/g)].map((m) => m[1] ?? `${m[0].includes('.schema.') ? 'schema.' : ''}${m[2]}`)
    const keywords = SCHEMA_MESSAGE_KEYS.map((k) => k.replace(/^forms\.problem\./, ''))
    const all = new Set([...ids.filter((i) => i !== 'schema.' && i !== 'schema'), ...keywords, 'otherNotMapping'])
    expect(all.size).toBeGreaterThan(20)
    for (const [code, messages] of [['en', en], ['ru', ru]] as const) {
      for (const id of all) {
        const v = id.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], messages.forms.problem)
        expect(typeof v === 'string' && v.length > 0, `${code}: forms.problem.${id}`).toBe(true)
      }
    }
  })
})

describe('withSchema', () => {
  it("a field rule wins over the schema's problem on the same path; others stay", () => {
    const rule: FieldProblem = { path: 'global_limits.max_connections', messageKey: 'forms.problem.global.unlimited' }
    const schema: FieldProblem[] = [
      { path: 'global_limits.max_connections', messageKey: 'forms.problem.schema.minimum', params: { limit: 1 } },
      { path: 'global_limits.max_streams', messageKey: 'forms.problem.schema.type.integer' },
    ]
    expect(withSchema([rule], schema)).toEqual([rule, schema[1]])
    expect(withSchema([], schema)).toEqual(schema)
  })
  it("a rule that covers an object leaves out the schema's problems under it, and only there", () => {
    const rule: FieldProblem = { path: 'rules.1.masks', messageKey: 'forms.problem.rule.matchEmpty', covers: 'rules.1' }
    const schema: FieldProblem[] = [
      { path: 'rules.1.path', messageKey: 'forms.problem.required' },
      { path: 'rules.1.action', messageKey: 'forms.problem.schema.unknownKey', params: { key: 'action' } },
      { path: 'rules.1.mask', messageKey: 'forms.problem.required' },
      { path: 'rules.10.mask', messageKey: 'forms.problem.required' },
      { path: 'rules.0.action', messageKey: 'forms.problem.schema.enum', params: { allowed: 'allow, block' } },
    ]
    expect(withSchema([rule], schema)).toEqual([rule, schema[3], schema[4]])
  })
})
