import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import en from '../../i18n/locales/en/forms.json'
import ru from '../../i18n/locales/ru/forms.json'
import { chainRules, clientGroupRules, clientRules, expandGroup, groupReferences, inlineClientNames, nameRules } from '../exit-rules'
import type { FieldProblem } from '../rules'

type E = Record<string, unknown>
const show = (ps: FieldProblem[]) => ps.map((p) => `${p.path}:${p.messageKey}`)
const k = (key: string) => `forms.problem.exit.${key}`

const uuid = 'b85798ef-e9dc-46a4-9a87-8da4499d36d0'
const socks = (name = 'a', extra: E = {}): E => ({ name, address: '192.0.2.1:1080', protocol: { type: 'socks' }, ...extra })
const vless = (extra: E = {}): E => ({ type: 'vless', user_id: uuid, ...extra })
const reality = (extra: E = {}): E => ({ type: 'reality', public_key: 'pk', sni_hostname: 'www.example.com', protocol: vless(), ...extra })
const wg = (extra: E = {}): E => ({ type: 'wireguard', private_key: 'k', public_key: 'p', addresses: ['10.0.0.2/32'], ...extra })
const hy2 = (extra: E = {}): E => ({ type: 'hysteria2', password: 'p', ...extra })
const tuic = (extra: E = {}): E => ({ type: 'tuic', uuid, password: 'p', ...extra })

const client = (c: E, path: string, key: string) => expect(show(clientRules(c, ''))).toContain(`${path}:${k(key)}`)
const cleanClient = (c: E) => expect(clientRules(c, '')).toEqual([])

describe('clientRules', () => {
  it('needs an address unless direct (client.rs:310-316)', () => {
    client({ protocol: { type: 'socks' } }, 'address', 'addressRequired')
    client({ address: '', protocol: { type: 'socks' } }, 'address', 'addressRequired')
    cleanClient({ protocol: { type: 'direct' } })
    expect(show(clientRules({ protocol: { type: 'socks' } }, 'client_proxies.2'))).toEqual([`client_proxies.2.address:${k('addressRequired')}`])
  })

  it('keeps udp for WireGuard: required there, refused by XHTTP (validate.rs:1353-1363, xhttp/connector.rs:103)', () => {
    client({ address: '192.0.2.1:51820', transport: 'tcp', protocol: wg() }, 'transport', 'wireguardUdp')
    client({ address: '192.0.2.1:51820', quic_settings: {}, protocol: wg() }, 'quic_settings', 'wireguardUdp')
    cleanClient({ address: '192.0.2.1:51820', protocol: wg() })
    client({ address: 'h.example:443', transport: 'udp', protocol: { type: 'tls', protocol: { type: 'xhttp', protocol: vless() } } }, 'transport', 'xhttpUdp')
  })

  it('needs transport quic for quic_settings, tcp for tcp_settings (validate.rs:1385-1400)', () => {
    client(socks('a', { quic_settings: {} }), 'quic_settings', 'quicSettingsNeedQuic')
    client(socks('a', { transport: 'quic', tcp_settings: {} }), 'tcp_settings', 'tcpSettingsTcpOnly')
    cleanClient(socks('a', { transport: 'quic', quic_settings: { sni_hostname: 'h.example' } }))
  })

  it('keeps direct and WireGuard out of wrappers (validate.rs:1329-1342)', () => {
    client({ address: 'h.example:443', protocol: { type: 'tls', protocol: { type: 'direct' } } }, 'protocol.protocol.type', 'wrapTopLevel')
    client({ address: 'h.example:443', protocol: { type: 'ws', protocol: wg() } }, 'protocol.protocol.type', 'wrapTopLevel')
    client({ address: 'h.example:443', protocol: { type: 'tls', protocol: { type: 'websocket', protocol: { type: 'direct' } } } }, 'protocol.protocol.protocol.type', 'wrapTopLevel')
  })

  it('needs VLESS without native encryption directly inside Vision (validate.rs:1275-1300)', () => {
    client({ address: 'h.example:443', protocol: { type: 'tls', vision: true, protocol: { type: 'trojan', password: 'p' } } }, 'protocol.vision', 'visionNeedsVless')
    client({ address: 'h.example:443', protocol: reality({ vision: true, protocol: vless({ encryption: 'mlkem768x25519plus.native.0rtt.x' }) }) }, 'protocol.vision', 'visionWithEncryption')
    cleanClient({ address: 'h.example:443', protocol: reality({ vision: true }) })
    cleanClient({ address: 'h.example:443', protocol: { type: 'tls', vision: true, protocol: vless() } })
  })

  it('VLESS-level vision needs encryption and refuses h2mux (validate.rs:1496-1513)', () => {
    client({ address: 'h.example:443', protocol: vless({ vision: true }) }, 'protocol.vision', 'vlessVisionNeedsEncryption')
    client({ address: 'h.example:443', protocol: vless({ vision: true, encryption: 'none' }) }, 'protocol.vision', 'vlessVisionNeedsEncryption')
    client({ address: 'h.example:443', protocol: vless({ vision: true, encryption: 'x', h2mux: {} }) }, 'protocol.h2mux', 'vlessVisionH2mux')
    cleanClient({ address: 'h.example:443', protocol: vless({ vision: true, encryption: 'x' }) })
  })

  it('Reality needs sni_hostname unless its own address is a hostname (validate.rs:1534-1539)', () => {
    client({ address: '203.0.113.7:443', protocol: reality({ sni_hostname: undefined }) }, 'protocol.sni_hostname', 'realitySni')
    // Inside another wrapper there is no default name to fall back on.
    client({ address: 'h.example:443', protocol: { type: 'tls', protocol: reality({ sni_hostname: undefined }) } }, 'protocol.protocol.sni_hostname', 'realitySni')
    cleanClient({ address: 'h.example:443', protocol: reality({ sni_hostname: undefined }) })
  })

  it('does not flag a Reality client without short_id: shoes only warns (validate.rs, "default short_id (all zeros)")', () => {
    cleanClient({ address: '203.0.113.7:443', protocol: reality() })
  })

  it('Snell refuses the 2022 ciphers (validate.rs:1516-1524)', () => {
    client({ address: 'h.example:443', protocol: { type: 'snell', cipher: '2022-blake3-aes-128-gcm', password: 'p' } }, 'protocol.cipher', 'snell2022')
    cleanClient({ address: 'h.example:443', protocol: { type: 'snell', cipher: 'aes-128-gcm', password: 'p' } })
  })

  it('a client TLS cert needs a key, and the reverse (validate.rs:1394-1402, 1550-1556)', () => {
    client({ address: 'h.example:443', protocol: { type: 'tls', cert: 'c.pem', protocol: vless() } }, 'protocol.key', 'certKeyPair')
    client({ address: 'h.example:443', protocol: { type: 'tls', key: 'k.pem', protocol: vless() } }, 'protocol.cert', 'certKeyPair')
    client(socks('a', { transport: 'quic', quic_settings: { key: 'k.pem' } }), 'quic_settings.cert', 'certKeyPair')
    cleanClient({ address: 'h.example:443', protocol: { type: 'tls', cert: 'c.pem', key: 'k.pem', protocol: vless() } })
  })

  it('key_exchange_groups are refused with shadowtls_password (client.rs:231-237)', () => {
    client({ address: 'h.example:443', protocol: { type: 'tls', shadowtls_password: 'p', key_exchange_groups: ['X25519'], protocol: vless() } }, 'protocol.key_exchange_groups', 'kexShadowtls')
    cleanClient({ address: 'h.example:443', protocol: { type: 'tls', key_exchange_groups: ['X25519'], protocol: vless() } })
  })

  it('runs Hysteria2 and TUIC over quic only, without TCP settings (quic_client/mod.rs:28-42)', () => {
    cleanClient({ address: '192.0.2.1:443', protocol: hy2() })
    cleanClient({ address: '192.0.2.1:443', transport: 'quic', quic_settings: { sni_hostname: 'h.example' }, protocol: tuic() })
    client({ address: '192.0.2.1:443', transport: 'tcp', protocol: hy2() }, 'transport', 'nativeQuicTransport')
    client({ address: '192.0.2.1:443', tcp_settings: {}, protocol: { type: 'tuicv5', uuid, password: 'p' } }, 'tcp_settings', 'nativeQuicTransport')
    expect(clientRules({ address: '192.0.2.1:443', transport: 'udp', protocol: { type: 'hy2', password: 'p' } }, '')).toContainEqual({ path: 'transport', messageKey: k('nativeQuicTransport'), params: { protocol: 'Hysteria2' } })
    client({ address: 'h.example:443', protocol: { type: 'tls', protocol: hy2() } }, 'protocol.protocol.type', 'wrapTopLevel')
  })

  it("checks Hysteria2's password, port hopping and TUIC's UUID (quic_client.rs at v0.3.7)", () => {
    const at = (p: E) => ({ address: '192.0.2.1:443', protocol: p })
    client(at(hy2({ password: 'a\nb' })), 'protocol.password', 'hy2Password')
    cleanClient(at(hy2({ password: 'tab\tand ünïcode' })))
    for (const ports of ['', '0', '443,0', '65536', '3-1', '1-', '1:3', 'x']) client(at(hy2({ hopping: { ports } })), 'protocol.hopping.ports', 'hoppingPorts')
    for (const ports of ['443', ' 443, 1000-1002,443,65535', '20000-50000']) cleanClient(at(hy2({ hopping: { ports } })))
    cleanClient(at(hy2({ hopping: { ports: '443', interval_secs: 5 } })))
    cleanClient(at(hy2({ hopping: { ports: '443', min_interval_secs: 5, max_interval_secs: 10 } })))
    client(at(hy2({ hopping: { ports: '443', interval_secs: 5, min_interval_secs: 5 } })), 'protocol.hopping.interval_secs', 'hoppingInterval')
    client(at(hy2({ hopping: { ports: '443', min_interval_secs: 5 } })), 'protocol.hopping.min_interval_secs', 'hoppingInterval')
    client(at(hy2({ hopping: { ports: '443', min_interval_secs: 10, max_interval_secs: 5 } })), 'protocol.hopping.min_interval_secs', 'hoppingInterval')
    client(at(hy2({ hopping: { ports: '443', interval_secs: 4 } })), 'protocol.hopping.interval_secs', 'hoppingInterval')
    for (const id of ['named-user', '0123456789abcdef0123456789abcdeg', '{b85798ef-e9dc-46a4-9a87-8da4499d36d0}']) client(at(tuic({ uuid: id })), 'protocol.uuid', 'tuicUuid')
    cleanClient(at(tuic({ uuid: 'B85798EFE9DC46A49A878DA4499D36D0' })))
  })

  it('reads client aliases as their canonical type', () => {
    client({ address: 'h.example:443', protocol: { type: 'ws', protocol: { type: 'direct' } } }, 'protocol.protocol.type', 'wrapTopLevel')
    client({ address: 'h.example:443', protocol: { type: 'tls', vision: true, protocol: { type: 'ss', cipher: 'aes-128-gcm', password: 'p' } } }, 'protocol.vision', 'visionNeedsVless')
  })
})

const groupsOf = (...entries: E[]) => new Map(entries.map((e) => [e.client_group as string, e]))
const group = (entry: E, others: E[] = []) => show(clientGroupRules(entry, groupsOf(entry, ...others)))
const hasGroup = (entry: E, path: string, key: string, others: E[] = []) => expect(group(entry, others)).toContain(`${path}:${k(key)}`)
const cleanGroup = (entry: E, others: E[] = []) => expect(clientGroupRules(entry, groupsOf(entry, ...others))).toEqual([])
const probe = 'https://www.gstatic.com/generate_204'
/** Members as the form writes them: each its own `{chain: [m]}` alternative. */
const wrap = (...members: unknown[]) => members.map((m) => ({ chain: [m] }))
const urlTest = (extra: E = {}): E => ({ client_group: 'auto', type: 'url-test', url: probe, client_chains: wrap(socks('a'), socks('b')), ...extra })

describe('clientGroupRules', () => {
  it('default is for a selector only, and names a member (groups.rs:205-208, selection.rs:150-170)', () => {
    hasGroup({ client_group: 'g', default: 'a', client_chains: wrap(socks('a')) }, 'default', 'defaultSelectorOnly')
    hasGroup({ client_group: 'g', type: 'selector', default: 'x', client_chains: wrap(socks('a')) }, 'default', 'defaultNotMember')
    cleanGroup({ client_group: 'g', type: 'selector', default: 'a', client_chains: wrap(socks('a'), 'direct') })
    // catalog.rs:307-314 maps `direct` to DIRECT before the membership check.
    cleanGroup({ client_group: 'g', type: 'selector', default: 'direct', client_chains: wrap(socks('a'), 'direct') })
    // A named chain is picked by its name.
    cleanGroup({ client_group: 'g', type: 'selector', default: 'via', client_chains: [{ name: 'via', chain: ['direct'] }, ...wrap('direct')] })
  })

  it('URL test fields only on a URL test, with url required (groups.rs:209-223)', () => {
    for (const key of ['url', 'interval', 'timeout', 'tolerance', 'lazy']) {
      hasGroup({ client_group: 'g', type: 'selector', [key]: key === 'url' ? probe : key === 'lazy' ? false : 10, client_chains: wrap(socks('a')) }, key, 'urlTestOnly')
    }
    hasGroup(urlTest({ url: undefined }), 'url', 'probeUrlRequired')
  })

  it('URL test interval 1-86400, timeout 1-60000 and at most interval·1000 (groups.rs:239-249)', () => {
    hasGroup(urlTest({ interval: 0 }), 'interval', 'interval')
    hasGroup(urlTest({ interval: 86_401 }), 'interval', 'interval')
    hasGroup(urlTest({ timeout: 0 }), 'timeout', 'urlTestTimeout')
    hasGroup(urlTest({ timeout: 60_001, interval: 3600 }), 'timeout', 'urlTestTimeout')
    // The default timeout (5000 ms) is longer than a one-second interval.
    hasGroup(urlTest({ interval: 1 }), 'timeout', 'urlTestTimeout')
    cleanGroup(urlTest({ interval: 5, timeout: 5000, tolerance: 10, lazy: false }))
  })

  it('refuses health_check and the fallback type, which shoes 0.3.7 removed (groups.rs:145-166, :232)', () => {
    // The schema refuses both too; the form's own rules don't add a second problem for them.
    expect(clientGroupRules({ client_group: 'g', health_check: { url: probe }, client_chains: wrap(socks('a')) }, new Map())).toEqual([])
  })

  it('refuses a probe URL outside the probe policy (control/probes.rs, validate_automatic_target)', () => {
    const bad = [
      'ftp://probe.example/',
      'http://u:p@probe.example/',
      'http://probe.example/#x',
      `http://probe.example/${'a'.repeat(2048)}`,
      'http://127.0.0.1/',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://169.254.1.1/',
      'http://[fe80::1]/',
      'http://198.18.0.1/',
      'http://198.19.255.1/',
      'http://0.0.0.0/',
      'http://[::]/',
      'http://224.0.0.1/',
      'http://[ff02::1]/',
      'not a url',
    ]
    for (const url of bad) hasGroup(urlTest({ url }), 'url', 'probeUrl')
    for (const url of [probe, 'http://198.20.0.1/', 'http://[2001:db8::1]/', 'http://localhost/']) cleanGroup(urlTest({ url }))
  })

  it('selector members need an explicit name, a multi-hop or pooled member too (catalog.rs:233-236)', () => {
    hasGroup({ client_group: 'g', type: 'selector', client_chains: wrap('direct', { address: '192.0.2.1:1', protocol: { type: 'socks' } }) }, 'client_chains.1', 'selectorMemberName')
    const two = [{ client_group: 'a', client_chains: wrap(socks('a1')) }, { client_group: 'b', client_chains: wrap(socks('b1')) }]
    hasGroup({ client_group: 'g', type: 'selector', client_chains: [{ chain: ['a', 'b'] }] }, 'client_chains.0', 'selectorMemberName', two)
    hasGroup({ client_group: 'g', type: 'selector', client_chains: [{ chain: [{ pool: ['a', 'b'] }] }] }, 'client_chains.0', 'selectorMemberName', two)
    cleanGroup({ client_group: 'g', type: 'selector', client_chains: [{ name: 'ab', chain: ['a', 'b'] }] }, two)
  })

  it('selector and URL test members are non-empty and distinct; a round robin allows repeats (selection.rs:150-170, url_test.rs:72-77)', () => {
    hasGroup({ client_group: 'g', type: 'selector', client_chains: [] }, 'client_chains', 'membersEmpty')
    hasGroup({ client_group: 'g', type: 'selector', client_chains: wrap('direct', 'direct') }, 'client_chains.1', 'membersDistinct')
    hasGroup(urlTest({ client_chains: wrap(socks('a'), socks('a')) }), 'client_chains.1', 'membersDistinct')
    // A wrapper and a bare name are one member (from_chain, groups.rs:46-62).
    hasGroup({ client_group: 'g', type: 'selector', client_chains: [{ chain: ['nl'] }, 'nl'] }, 'client_chains.1', 'membersDistinct', [{ client_group: 'nl', client_chains: wrap(socks('x')) }])
    // An unnamed plain direct client is DIRECT, the same member as `direct` (catalog.rs:266-283).
    hasGroup(urlTest({ client_chains: wrap('direct', { protocol: { type: 'direct' } }) }), 'client_chains.1', 'membersDistinct')
    cleanGroup({ client_group: 'rr', client_chains: wrap('direct', 'direct') })
  })

  it('checks the hops inside each member as a chain: direct, WireGuard and XHTTP over QUIC only at hop 0 (compiler.rs:211, composition.rs:63-85)', () => {
    const nl = { client_group: 'nl', client_chains: wrap(socks('n1')) }
    hasGroup({ client_group: 'g', client_chains: [{ chain: ['nl', 'direct'] }] }, 'client_chains.0.chain.1', 'directHop0', [nl])
    hasGroup({ client_group: 'g', client_chains: [{ chain: ['nl', { name: 'w', address: '192.0.2.1:51820', protocol: wg() }] }] }, 'client_chains.0.chain.1', 'wireguardHop0', [nl])
    // A plain list is one chain: the same rule, on the list's own hop.
    hasGroup({ client_group: 'g', client_chains: ['nl', 'direct'] }, 'client_chains.1', 'directHop0', [nl])
    cleanGroup({ client_group: 'g', client_chains: [{ chain: ['direct', 'nl'] }] }, [nl])
    hasGroup({ client_group: 'g', client_chains: [{ chain: [] }] }, 'client_chains.0.chain', 'chainEmpty')
  })

  it('refuses both spellings at once (groups.rs:185-188)', () => {
    hasGroup({ client_group: 'g', client_chains: wrap('direct'), client_proxies: ['direct'] }, 'client_proxies', 'membersBothSpellings')
  })

  it('reads the deprecated client_proxies, each item an alternative (groups.rs:189-202)', () => {
    hasGroup({ client_group: 'g', type: 'selector', client_proxies: ['direct', 'direct'] }, 'client_proxies.1', 'membersDistinct')
    hasGroup({ client_group: 'g', type: 'selector', client_proxies: ['direct', { address: '192.0.2.1:1', protocol: { type: 'socks' } }] }, 'client_proxies.1', 'selectorMemberName')
    cleanGroup({ client_group: 'one', client_proxy: socks('one-1') })
  })

  it('refuses a self-reference, a cycle and an unknown reference (validate.rs:699-726)', () => {
    hasGroup({ client_group: 'g', client_chains: wrap('direct', 'g') }, 'client_chains.1.chain.0', 'selfReference')
    const b = { client_group: 'b', client_chains: wrap('g') }
    hasGroup({ client_group: 'g', client_chains: wrap('b') }, 'client_chains.0.chain.0', 'cycle', [b])
    hasGroup({ client_group: 'g', client_chains: wrap('nope') }, 'client_chains.0.chain.0', 'unknownGroup')
    hasGroup({ client_group: 'g', client_chains: [{ chain: [{ pool: ['direct', 'nope'] }] }] }, 'client_chains.0.chain.0.pool.1', 'unknownGroup')
    // WireGuard peer chains are walked too.
    const viaPeer = { client_group: 'g', client_chains: wrap({ name: 'w', address: '192.0.2.1:51820', protocol: wg({ peer_client_chain: ['nope'] }) }) }
    hasGroup(viaPeer, 'client_chains.0.chain.0.protocol.peer_client_chain.0', 'unknownGroup')
    expect(clientGroupRules({ client_group: 'g', client_chain: 'nope' }, new Map())).toContainEqual({ path: 'client_chain', messageKey: k('unknownGroup'), params: { name: 'nope' } })
  })

  it('an inline client or a named chain claims a controller name: not one another entry has, the group name or a sibling name (catalog.rs:222-283)', () => {
    const named = (entry: E, taken: string[]) => show(clientGroupRules(entry, new Map(), taken)).filter((p) => p.includes('clientNameTaken'))
    expect(named({ client_group: 'g', client_chains: wrap(socks('edge')) }, ['edge'])).toContain(`client_chains.0.chain.0.name:${k('clientNameTaken')}`)
    expect(named({ client_group: 'g', client_chains: wrap(socks('g')) }, [])).toContain(`client_chains.0.chain.0.name:${k('clientNameTaken')}`)
    expect(named({ client_group: 'g', client_chains: wrap(socks('a'), socks('a')) }, [])).toEqual([`client_chains.1.chain.0.name:${k('clientNameTaken')}`])
    expect(named({ client_group: 'g', client_chains: [{ name: 'edge', chain: ['direct'] }] }, ['edge'])).toEqual([`client_chains.0.name:${k('clientNameTaken')}`])
    const peer = { name: 'w', address: '192.0.2.1:51820', protocol: wg({ peer_client_chain: [socks('edge')] }) }
    expect(named({ client_group: 'g', client_chains: wrap(peer) }, ['edge'])).toContain(`client_chains.0.chain.0.protocol.peer_client_chain.0.name:${k('clientNameTaken')}`)
    expect(clientGroupRules({ client_group: 'g', client_chains: wrap(socks('a'), socks('b')) }, new Map(), ['g', 'edge'])).toEqual([])
  })

  it("an inline client can't take a name the controller keeps: DIRECT, REJECT, GLOBAL (catalog.rs:218-230)", () => {
    const reserved = 'forms.problem.nameReserved'
    for (const name of ['DIRECT', 'REJECT', 'GLOBAL']) {
      expect(clientGroupRules({ client_group: 'g', client_chains: wrap(socks(name)) }, new Map())).toContainEqual({ path: 'client_chains.0.chain.0.name', messageKey: reserved, params: { name } })
    }
    // Case matters, and `direct` is only reserved as a group name.
    expect(clientGroupRules({ client_group: 'g', client_chains: wrap(socks('direct'), socks('Global')) }, new Map())).toEqual([])
  })

  it('runs clientRules on inline members, in a chain too', () => {
    hasGroup({ client_group: 'g', client_chains: wrap(socks('a'), { name: 'b', protocol: { type: 'socks' } }) }, 'client_chains.1.chain.0.address', 'addressRequired')
    hasGroup({ client_group: 'g', client_chains: [{ name: 'c', chain: ['direct', { name: 'b', protocol: { type: 'socks' } }] }] }, 'client_chains.0.chain.1.address', 'addressRequired')
  })

  it('passes a sound group of each type', () => {
    const nl = { client_group: 'nl', client_chains: wrap({ name: 'nl-1', address: '203.0.113.7:443', protocol: reality() }) }
    cleanGroup({ client_group: 'rr', client_chains: wrap('nl', socks('x'), 'nl') }, [nl])
    cleanGroup({ client_group: 'pick', type: 'selector', default: 'nl', client_chains: wrap('nl', 'direct', socks('x')) }, [nl])
    cleanGroup(urlTest({ client_chains: wrap('nl', socks('x')) }), [nl])
    cleanGroup({ client_group: 'one', client_chains: wrap(socks('one-1')) })
    cleanGroup({ client_group: 'mixed', client_chains: [{ name: 'via-nl', chain: ['nl', socks('y')] }, { chain: [{ pool: ['nl', 'direct'] }] }, 'direct'] }, [nl])
  })
})

const groups = groupsOf(
  { client_group: 'nl', client_chains: wrap(socks('nl-1')) },
  { client_group: 'de', client_chains: wrap(socks('de-1'), socks('de-2')) },
  { client_group: 'home', client_chains: wrap({ name: 'h', protocol: { type: 'direct' } }) },
  { client_group: 'wgx', client_chains: wrap({ name: 'w', address: '192.0.2.1:51820', protocol: wg() }) },
  { client_group: 'h3', client_chains: wrap({ name: 'x', address: 'h.example:443', transport: 'quic', protocol: { type: 'xhttp', protocol: vless() } }) },
  { client_group: 'hy', client_chains: wrap({ name: 'y', address: '192.0.2.1:443', protocol: hy2() }) },
  { client_group: 'kex', client_chains: wrap(socks('q', { transport: 'quic', quic_settings: { key_exchange_groups: ['X25519'] } })) },
  { client_group: 'outer', client_chains: wrap('home') },
  // A member chain whose second hop is direct, and a deprecated spelling.
  { client_group: 'deep', client_chains: [{ name: 'deep-1', chain: ['nl', 'de'] }] },
  { client_group: 'old', client_proxies: ['home'] },
)
const chain = (hops: unknown[]) => show(chainRules(hops, groups, 'rules.0.client_chain'))
const hasChain = (hops: unknown[], path: string, key: string) => expect(chain(hops)).toContain(`${path}:${k(key)}`)

describe('chainRules', () => {
  it('direct, WireGuard and XHTTP over QUIC only at hop 0, after expanding the group (validate.rs:2234-2296)', () => {
    hasChain(['nl', 'home'], 'rules.0.client_chain.1', 'directHop0')
    hasChain(['nl', 'direct'], 'rules.0.client_chain.1', 'directHop0')
    hasChain(['nl', 'outer'], 'rules.0.client_chain.1', 'directHop0')
    hasChain(['nl', { pool: ['de', 'home'] }], 'rules.0.client_chain.1', 'directHop0')
    hasChain(['nl', 'wgx'], 'rules.0.client_chain.1', 'wireguardHop0')
    hasChain(['nl', 'h3'], 'rules.0.client_chain.1', 'xhttpH3Hop0')
    expect(chain(['home', 'nl'])).toEqual([])
    expect(chain(['wgx', 'nl'])).toEqual([])
    expect(chain(['h3', 'nl'])).toEqual([])
  })

  it('Hysteria2 and TUIC only at hop 0 (quic_client/mod.rs:28-42, compiler.rs:242)', () => {
    hasChain(['nl', 'hy'], 'rules.0.client_chain.1', 'nativeQuicHop0')
    hasChain(['nl', { name: 't', address: '192.0.2.1:443', protocol: tuic() }], 'rules.0.client_chain.1', 'nativeQuicHop0')
    expect(chain(['hy', 'nl'])).toEqual([])
  })

  it('QUIC key_exchange_groups only at hop 0 (client.rs:385-399, validate.rs:2356-2366)', () => {
    hasChain(['nl', 'kex'], 'rules.0.client_chain.1', 'quicKexHop0')
    expect(chain(['kex', 'nl'])).toEqual([])
  })

  it('flags an unknown group in a hop (validate.rs:2318-2346)', () => {
    expect(chainRules(['nl', 'nope'], groups, 'c')).toContainEqual({ path: 'c.1', messageKey: k('unknownGroup'), params: { name: 'nope' } })
    hasChain([{ pool: ['nl', 'nope'] }], 'rules.0.client_chain.0.pool.1', 'unknownGroup')
  })

  it('refuses an empty chain and an empty pool (rules.rs:131-141)', () => {
    hasChain([], 'rules.0.client_chain', 'chainEmpty')
    hasChain([{ pool: [] }], 'rules.0.client_chain.0.pool', 'chainEmpty')
  })

  it("a group's member chains count past the hop that names them (plan_ops.rs walk_positions)", () => {
    // deep's member is nl → de: at hop 0 its own second hop is the group's check, not the route's.
    expect(chain(['deep', 'nl'])).toEqual([])
    hasChain(['nl', 'old'], 'rules.0.client_chain.1', 'directHop0')
  })

  it('passes a sound two-hop chain', () => {
    expect(chain(['nl', 'de'])).toEqual([])
    expect(chain([{ pool: ['nl', 'de'] }, 'nl'])).toEqual([])
  })
})

describe('groupReferences and expandGroup', () => {
  it('collects names in chain and member positions, as names.rs walks inline clients', () => {
    expect(groupReferences({ client_group: 'g', client_proxies: ['a', socks('x'), { name: 'w', protocol: wg({ peer_client_chain: ['b', { pool: ['c'] }] }) }] })).toEqual(['a', 'b', 'c'])
    expect(groupReferences({ client_group: 'g', client_proxy: 'a' })).toEqual(['a'])
    expect(groupReferences({ client_group: 'g', client_chains: [{ chain: ['a', { pool: ['b'] }] }, { name: 'n', chain: ['c'] }, 'd'] })).toEqual(['a', 'b', 'c', 'd'])
    expect(groupReferences({ client_group: 'g', client_chain: ['a', 'b'] })).toEqual(['a', 'b'])
    const server = {
      address: '0.0.0.0:443',
      rules: [
        { masks: '0.0.0.0/0', action: 'allow', client_chain: ['r1', { pool: ['r2', socks('x')] }] },
        { masks: '10.0.0.0/8', action: 'block', client_chain: 'blocked' },
        { masks: '0.0.0.0/0', client_chains: [{ chain: ['r3'] }, 'r4'] },
      ],
      protocol: {
        type: 'tls',
        tls_targets: { 'a.example': { protocol: { type: 'socks' }, override_rules: [{ masks: '0.0.0.0/0', client_proxy: 't1' }] } },
        shadowtls_targets: { 'b.example': { password: 'p', handshake: { address: 'b.example:443', client_chain: 't2' }, protocol: { type: 'socks' } } },
        reality_targets: { 'c.example': { private_key: 'k', dest: 'c.example:443', dest_client_chain: 't3', protocol: { type: 'ws', targets: [{ protocol: { type: 'wireguard', peer_client_chain: ['t4'] } }] } } },
      },
      dns: { servers: ['1.1.1.1', { url: 'tls://1.1.1.1', client_chain: 'd1' }] },
    }
    expect(groupReferences(server)).toEqual(['r1', 'r2', 'r3', 'r4', 't1', 't2', 't4', 't3', 'd1'])
    expect(groupReferences({ rule_group: 'rg', rules: [{ masks: '0.0.0.0/0', client_chain: 'x' }] })).toEqual(['x'])
    expect(groupReferences({ dns_group: 'dg', dns_servers: [{ url: 'tls://1.1.1.1', client_chain: ['y'] }] })).toEqual(['y'])
  })

  it('lists the explicit names of inline clients anywhere in an entry, as names.rs does', () => {
    const server = {
      name: 'edge',
      rules: [
        { masks: '0.0.0.0/0', client_chain: ['nl', socks('r1'), { pool: [socks('r2')] }] },
        { masks: '10.0.0.0/8', action: 'block', client_chain: socks('blocked') },
      ],
      protocol: { type: 'socks' },
    }
    expect(inlineClientNames(server)).toEqual([
      { name: 'r1', path: 'rules.0.client_chain.1.name' },
      { name: 'r2', path: 'rules.0.client_chain.2.pool.0.name' },
    ])
    expect(inlineClientNames({ client_group: 'g', client_proxy: socks('one') })).toEqual([{ name: 'one', path: 'client_proxy.name' }])
    expect(inlineClientNames({ client_group: 'g', client_proxies: ['nl', { address: '192.0.2.1:1', protocol: { type: 'socks' } }] })).toEqual([])
    // A group's named chain claims a controller name too (catalog.rs:237-243).
    expect(inlineClientNames({ client_group: 'g', client_chains: [{ chain: [socks('one')] }, { name: 'via', chain: ['nl', socks('two')] }] })).toEqual([
      { name: 'one', path: 'client_chains.0.chain.0.name' },
      { name: 'via', path: 'client_chains.1.name' },
      { name: 'two', path: 'client_chains.1.chain.1.name' },
    ])
  })

  it('expands a group to its inline clients, recursively and guarded against cycles', () => {
    expect(expandGroup('outer', groups)).toEqual([{ name: 'h', protocol: { type: 'direct' } }])
    expect(expandGroup('direct', groups)).toEqual([{ protocol: { type: 'direct' } }])
    expect(expandGroup('nope', groups)).toEqual([])
    const loop = groupsOf({ client_group: 'a', client_chains: wrap('b', socks('a1')) }, { client_group: 'b', client_chains: wrap('a', socks('b1')) })
    // Every hop of every member chain, and the deprecated spelling.
    expect(expandGroup('deep', groups).map((c) => c.name)).toEqual(['nl-1', 'de-1', 'de-2'])
    expect(expandGroup('old', groups)).toEqual([{ name: 'h', protocol: { type: 'direct' } }])
    expect(expandGroup('a', loop).map((c) => c.name)).toEqual(['b1', 'a1'])
  })
})

describe('nameRules', () => {
  const names = (entry: E, group: boolean, taken: string[] = []) => show(nameRules(entry, group, taken))

  it("refuses the controller's reserved names for a listener, a TUN and a group (catalog.rs:205-216)", () => {
    for (const name of ['DIRECT', 'REJECT', 'GLOBAL']) {
      expect(names({ name, address: '0.0.0.0:1080' }, false)).toEqual(['name:forms.problem.nameReserved'])
      expect(names({ name, device_name: 'tun0' }, false)).toEqual(['name:forms.problem.nameReserved'])
      expect(names({ client_group: name }, true)).toEqual(['client_group:forms.problem.nameReserved'])
    }
    expect(nameRules({ client_group: 'GLOBAL' }, true, [])[0].params).toEqual({ name: 'GLOBAL' })
  })

  it("refuses a group named direct, shoes' built-in one (validate.rs:98-101, :153-160), but not a listener", () => {
    expect(names({ client_group: 'direct' }, true)).toEqual([`client_group:${k('directReserved')}`])
    expect(names({ name: 'direct', address: '0.0.0.0:1080' }, false)).toEqual([])
  })

  it('flags a name another entry takes, and nothing for a free or missing one', () => {
    expect(names({ name: 'edge' }, false, ['edge'])).toEqual(['name:forms.problem.nameTaken'])
    expect(names({ client_group: 'nl' }, true, ['edge'])).toEqual([])
    expect(names({ address: '0.0.0.0:1080' }, false, [''])).toEqual([])
  })
})

describe('exit problem messages', () => {
  it('every key the exit rules emit has English and Russian text', () => {
    // A variable keeps Vite from rewriting the URL into an asset path.
    const file = '../exit-rules.ts'
    const src = readFileSync(new URL(file, import.meta.url), 'utf8')
    const ids = [...src.matchAll(/msg\('exit\.([A-Za-z0-9]+)'\)/g)].map((m) => m[1])
    expect(ids.length).toBeGreaterThan(30)
    for (const [code, messages] of [['en', en], ['ru', ru]] as const) {
      const exit = messages.forms.problem.exit as Record<string, string>
      for (const id of ids) expect(exit[id], `${code}: forms.problem.exit.${id}`).toBeTruthy()
    }
  })
})
