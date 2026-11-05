import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import en from '../../i18n/locales/en/forms.json'
import ru from '../../i18n/locales/ru/forms.json'
import { effectiveTransport, fieldRules, type FieldProblem } from '../rules'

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

  it('a Hysteria2 or TUIC listener without a transport is flagged (it is not a default in 0.3.6)', () => {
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
    const wg = { address: '0.0.0.0:51820', protocol: { type: 'wireguard' } }
    clean(wg)
    has({ ...wg, tcp_settings: {} }, 'tcp_settings', 'tcpSettingsTcpOnly')
    has({ ...wg, quic_settings: cert }, 'quic_settings', 'quicSettingsRefused')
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
    const keywords = ['unknownKey', 'enum', 'type', 'minItems', 'minimum', 'maximum', 'pattern', 'format', 'const', 'uniqueItems', 'anyOf', 'anyOfTypes'].map((k) => `schema.${k}`)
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
