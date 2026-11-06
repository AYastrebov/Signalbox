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
const urlTest = (extra: E = {}): E => ({ client_group: 'auto', type: 'url-test', url: probe, client_proxies: [socks('a'), socks('b')], ...extra })
const fallback = (extra: E = {}): E => ({ client_group: 'fb', type: 'fallback', health_check: { url: probe, interval_secs: 300 }, client_proxies: [socks('a'), socks('b')], ...extra })

describe('clientGroupRules', () => {
  it('default is for a selector only, and names a member (groups.rs:100-102, selection.rs:178-182)', () => {
    hasGroup({ client_group: 'g', default: 'a', client_proxies: [socks('a')] }, 'default', 'defaultSelectorOnly')
    hasGroup({ client_group: 'g', type: 'selector', default: 'x', client_proxies: [socks('a')] }, 'default', 'defaultNotMember')
    cleanGroup({ client_group: 'g', type: 'selector', default: 'a', client_proxies: [socks('a'), 'direct'] })
    // `default: direct` picks the built-in direct member (catalog.rs:308-315).
    cleanGroup({ client_group: 'g', type: 'selector', default: 'direct', client_proxies: [socks('a'), 'direct'] })
  })

  it('URL test fields only on a URL test, with url required (groups.rs:107-136)', () => {
    for (const key of ['url', 'interval', 'timeout', 'tolerance', 'lazy']) {
      hasGroup({ client_group: 'g', type: 'selector', [key]: key === 'url' ? probe : key === 'lazy' ? false : 10, client_proxies: [socks('a')] }, key, 'urlTestOnly')
    }
    hasGroup(urlTest({ url: undefined }), 'url', 'probeUrlRequired')
  })

  it('URL test interval 1-86400, timeout 1-60000 and at most interval·1000 (groups.rs:147-156)', () => {
    hasGroup(urlTest({ interval: 0 }), 'interval', 'interval')
    hasGroup(urlTest({ interval: 86_401 }), 'interval', 'interval')
    hasGroup(urlTest({ timeout: 0 }), 'timeout', 'urlTestTimeout')
    hasGroup(urlTest({ timeout: 60_001, interval: 3600 }), 'timeout', 'urlTestTimeout')
    // The default timeout (5000 ms) is longer than a one-second interval.
    hasGroup(urlTest({ interval: 1 }), 'timeout', 'urlTestTimeout')
    cleanGroup(urlTest({ interval: 5, timeout: 5000, tolerance: 10, lazy: false }))
  })

  it('health_check only on a fallback and required there, timeout_ms 1-32767 (groups.rs:103-122, control/health.rs:55-66)', () => {
    hasGroup({ client_group: 'g', health_check: { url: probe, interval_secs: 30 }, client_proxies: [socks('a')] }, 'health_check', 'healthCheckFallbackOnly')
    hasGroup({ client_group: 'g', health_check: null, client_proxies: [socks('a')] }, 'health_check', 'healthCheckFallbackOnly')
    hasGroup(fallback({ health_check: undefined }), 'health_check', 'healthCheckRequired')
    hasGroup(fallback({ health_check: { url: probe, interval_secs: 30, timeout_ms: 0 } }), 'health_check.timeout_ms', 'checkTimeout')
    hasGroup(fallback({ health_check: { url: probe, interval_secs: 30, timeout_ms: 32_768 } }), 'health_check.timeout_ms', 'checkTimeout')
    hasGroup(fallback({ health_check: { url: probe, interval_secs: 0 } }), 'health_check.interval_secs', 'interval')
    hasGroup(fallback({ health_check: { url: probe, interval_secs: 30, expected_status: 99 } }), 'health_check.expected_status', 'expectedStatus')
  })

  it('refuses a probe URL outside the probe policy (control/probes.rs:249-277, 889-905)', () => {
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
    for (const url of bad) {
      hasGroup(urlTest({ url }), 'url', 'probeUrl')
      hasGroup(fallback({ health_check: { url, interval_secs: 30 } }), 'health_check.url', 'probeUrl')
    }
    for (const url of [probe, 'http://198.20.0.1/', 'http://[2001:db8::1]/', 'http://localhost/']) cleanGroup(urlTest({ url }))
  })

  it('selector inline members need a name (catalog.rs:301-306)', () => {
    hasGroup({ client_group: 'g', type: 'selector', client_proxies: ['direct', { address: '192.0.2.1:1', protocol: { type: 'socks' } }] }, 'client_proxies.1', 'selectorMemberName')
  })

  it('selector and URL test members are distinct; fallback members non-empty and distinct', () => {
    // control/selection.rs:170-190
    hasGroup({ client_group: 'g', type: 'selector', client_proxies: ['direct', 'direct'] }, 'client_proxies.1', 'membersDistinct')
    // control/url_test.rs:116-121: an inline client's name counts as its member name.
    hasGroup(urlTest({ client_proxies: [socks('a'), socks('a')] }), 'client_proxies.1', 'membersDistinct')
    // catalog.rs:283-289
    hasGroup(fallback({ client_proxies: [] }), 'client_proxies', 'membersEmpty')
    hasGroup(fallback({ client_proxies: ['nl', 'nl'] }), 'client_proxies.1', 'membersDistinct', [{ client_group: 'nl', client_proxies: [socks('x')] }])
    // An unnamed plain direct client is DIRECT, the same member as the built-in group.
    hasGroup(fallback({ client_proxies: ['direct', { protocol: { type: 'direct' } }] }), 'client_proxies.1', 'membersDistinct')
    // Round robin allows repeats; they act as weight.
    cleanGroup({ client_group: 'rr', client_proxies: ['direct', 'direct'] })
  })

  it('a fallback refuses a WireGuard exit with more than one peer_client_chain path (config/health.rs:16-60)', () => {
    const two = { client_group: 'two', client_proxies: [socks('p1'), socks('p2')] }
    const wgMulti = { name: 'w', address: '192.0.2.1:51820', protocol: wg({ peer_client_chain: ['two'] }) }
    hasGroup(fallback({ client_proxies: [wgMulti, socks('b')] }), 'client_proxies.0', 'fallbackWireguard', [two])
    const pool = { name: 'w', address: '192.0.2.1:51820', protocol: wg({ peer_client_chain: [{ pool: [socks('p1'), socks('p2')] }] }) }
    hasGroup(fallback({ client_proxies: [pool] }), 'client_proxies.0', 'fallbackWireguard')
    // One path is fine, and so is the multi-path exit outside a fallback.
    const one = { name: 'w', address: '192.0.2.1:51820', protocol: wg({ peer_client_chain: [socks('p1')] }) }
    cleanGroup(fallback({ client_proxies: [one] }))
    cleanGroup({ client_group: 'rr', client_proxies: [wgMulti] }, [two])
  })

  it('refuses a self-reference, a cycle and an unknown reference (validate.rs:447-476)', () => {
    hasGroup({ client_group: 'g', client_proxies: ['direct', 'g'] }, 'client_proxies.1', 'selfReference')
    const b = { client_group: 'b', client_proxies: ['g'] }
    hasGroup({ client_group: 'g', client_proxies: ['b'] }, 'client_proxies.0', 'cycle', [b])
    hasGroup({ client_group: 'g', client_proxies: ['nope'] }, 'client_proxies.0', 'unknownGroup')
    // A WireGuard member's peer chain is a dependency too (collect_client_dependencies).
    const viaPeer = { client_group: 'g', client_proxies: [{ name: 'w', address: '192.0.2.1:51820', protocol: wg({ peer_client_chain: ['nope'] }) }] }
    hasGroup(viaPeer, 'client_proxies.0.protocol.peer_client_chain.0', 'unknownGroup')
    expect(clientGroupRules({ client_group: 'g', client_proxy: 'nope' }, new Map())).toContainEqual({ path: 'client_proxy', messageKey: k('unknownGroup'), params: { name: 'nope' } })
  })

  it('an inline client name claims a controller name: not one another entry has, the group name or a sibling name (catalog.rs:205-265)', () => {
    const named = (entry: E, taken: string[]) => show(clientGroupRules(entry, groupsOf(entry), taken))
    expect(named({ client_group: 'g', client_proxies: [socks('edge')] }, ['edge'])).toContain(`client_proxies.0.name:${k('clientNameTaken')}`)
    expect(named({ client_group: 'g', client_proxies: [socks('g')] }, [])).toContain(`client_proxies.0.name:${k('clientNameTaken')}`)
    expect(named({ client_group: 'g', client_proxies: [socks('a'), socks('a')] }, [])).toEqual([`client_proxies.1.name:${k('clientNameTaken')}`])
    const peer = { name: 'w', address: '192.0.2.1:51820', protocol: wg({ peer_client_chain: [socks('edge')] }) }
    expect(named({ client_group: 'g', client_proxies: [peer] }, ['edge'])).toContain(`client_proxies.0.protocol.peer_client_chain.0.name:${k('clientNameTaken')}`)
    expect(clientGroupRules({ client_group: 'g', client_proxies: [socks('a'), socks('b')] }, new Map(), ['g', 'edge'])).toEqual([])
  })

  it("an inline client can't take a name the controller keeps: DIRECT, REJECT, GLOBAL (catalog.rs:205-216)", () => {
    const reserved = 'forms.problem.nameReserved'
    for (const name of ['DIRECT', 'REJECT', 'GLOBAL']) {
      expect(clientGroupRules({ client_group: 'g', client_proxies: [socks(name)] }, new Map())).toContainEqual({ path: 'client_proxies.0.name', messageKey: reserved, params: { name } })
    }
    // Exact case only: shoes' set holds the upper-case names.
    expect(clientGroupRules({ client_group: 'g', client_proxies: [socks('direct'), socks('Global')] }, new Map())).toEqual([])
  })

  it('runs clientRules on inline members', () => {
    hasGroup({ client_group: 'g', client_proxies: [socks('a'), { name: 'b', protocol: { type: 'socks' } }] }, 'client_proxies.1.address', 'addressRequired')
  })

  it('passes a sound group of each type', () => {
    const nl = { client_group: 'nl', client_proxies: [{ name: 'nl-1', address: '203.0.113.7:443', protocol: reality() }] }
    cleanGroup({ client_group: 'rr', client_proxies: ['nl', socks('x'), 'nl'] }, [nl])
    cleanGroup({ client_group: 'pick', type: 'selector', default: 'nl', client_proxies: ['nl', 'direct', socks('x')] }, [nl])
    cleanGroup(urlTest({ client_proxies: ['nl', socks('x')] }), [nl])
    cleanGroup(fallback({ client_proxies: ['nl', 'direct'] }), [nl])
    cleanGroup({ client_group: 'one', client_proxy: socks('one-1') })
  })
})

const groups = groupsOf(
  { client_group: 'nl', client_proxies: [socks('nl-1')] },
  { client_group: 'de', client_proxies: [socks('de-1'), socks('de-2')] },
  { client_group: 'home', client_proxies: [{ name: 'h', protocol: { type: 'direct' } }] },
  { client_group: 'wgx', client_proxies: [{ name: 'w', address: '192.0.2.1:51820', protocol: wg() }] },
  { client_group: 'h3', client_proxies: [{ name: 'x', address: 'h.example:443', transport: 'quic', protocol: { type: 'xhttp', protocol: vless() } }] },
  { client_group: 'kex', client_proxies: [socks('q', { transport: 'quic', quic_settings: { key_exchange_groups: ['X25519'] } })] },
  { client_group: 'outer', client_proxies: ['home'] },
  { client_group: 'fb', type: 'fallback', health_check: { url: probe, interval_secs: 30 }, client_proxies: [{ name: 'n', address: 'h.example:443', protocol: { type: 'naiveproxy', username: 'u', password: 'p' } }] },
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

  it('with a fallback in the chain, refuses NaiveProxy after a hop of several exits (config/health.rs:16-50)', () => {
    hasChain(['de', 'fb'], 'rules.0.client_chain.1', 'fallbackNaive')
    expect(chain(['nl', 'fb'])).toEqual([])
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
  })

  it('expands a group to its inline clients, recursively and guarded against cycles', () => {
    expect(expandGroup('outer', groups)).toEqual([{ name: 'h', protocol: { type: 'direct' } }])
    expect(expandGroup('direct', groups)).toEqual([{ protocol: { type: 'direct' } }])
    expect(expandGroup('nope', groups)).toEqual([])
    const loop = groupsOf({ client_group: 'a', client_proxies: ['b', socks('a1')] }, { client_group: 'b', client_proxies: ['a', socks('b1')] })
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
