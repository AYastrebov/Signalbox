import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import shoes from '../../../../schema/shoes-config.panel-0.3.8-3.json'
import { clientGroups, oneServerExit } from '../../components/exits/exit-info'
import { wrapHop } from '../group-members'
import { routeProblems, routeThroughChain, routeThroughExit } from '../../components/forms/RouteChoice.vue'
import { namesInUse, rowKey } from '../../components/listeners/listener-info'
import { sortKeys, type Schema } from '../../lib/schema-walk'
import type { EntryRow } from '../../types/hub'
import { clientGroupRules, nameRules } from '../exit-rules'
import { withGuard } from '../guard'
import { fieldRules, type FieldProblem } from '../rules'
import { validateEntry } from '../validate'
import { importClient, importServer } from '../wireguard-conf'
import { CLIENT_CONF, SERVER_CONF } from './wireguard-confs'

// Exits, groups and routing modes built with the forms' own helpers. The sidecar's e2e
// (`exits_pass_shoes_check`, `exit_refusals_match_shoes`) runs the pinned `shoes check` on them.
// Run `UPDATE_EXIT_FIXTURES=1 npx vitest run src/forms/__tests__/exit-fixtures.spec.ts` after a change.

const schema = shoes as unknown as Schema
type Obj = Record<string, any>

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../../sidecar/tests/fixtures')
const ACCEPTED_DIR = join(ROOT, 'exits')
const REFUSED_DIR = join(ROOT, 'exits-refused')

// Made-up credentials in a shape shoes decodes. The Reality key pair came from the pinned
// `shoes generate-reality-keypair`; the WireGuard and Shadowsocks 2022 keys are 32 fixed bytes.
const REALITY_PUBLIC_KEY = 'LxYAM_MeghcaVsB7mJFVPSFDKuXurwaRyOt8B0fTLCw'
const KEY_32 = btoa('0123456789abcdef0123456789abcdef')
const OTHER_KEY_32 = btoa('fedcba9876543210fedcba9876543210')
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const PROBE = 'https://www.gstatic.com/generate_204'
const SNI = 'www.example.com'

const vless = (n = 1): Obj => ({ type: 'vless', user_id: uuid(n) })
const ss2022 = (): Obj => ({ type: 'shadowsocks', cipher: '2022-blake3-aes-256-gcm', password: KEY_32 })
const vmess = (): Obj => ({ type: 'vmess', cipher: 'aes-128-gcm', user_id: uuid(2) })
const inTls = (protocol: Obj, extra: Obj = {}): Obj => ({ type: 'tls', sni_hostname: SNI, ...extra, protocol })
const realityVision = (n = 1): Obj => ({ type: 'reality', public_key: REALITY_PUBLIC_KEY, short_id: '0123456789abcdef', sni_hostname: SNI, vision: true, protocol: vless(n) })
const wireguard = (): Obj => ({ type: 'wireguard', private_key: KEY_32, public_key: OTHER_KEY_32, addresses: ['10.8.0.2/32'] })
// AmneziaWG and Phobos (spec 32): a set of each kind an exit may copy from a server.
const AMNEZIA = { jc: 4, jmin: 40, jmax: 80, s1: 20, s2: 130, s3: 12, s4: 12, h1: '100-200', h2: '300-400', h3: 500, h4: '700-800', i1: '<b 0xc300><r 8><t>' }
const amneziawg = (extra: Obj = {}): Obj => ({ ...wireguard(), amnezia: { ...AMNEZIA, ...extra } })
// Native QUIC (spec 28 B5): Hysteria2 with Salamander and port hopping, and TUIC.
const hysteria2 = (extra: Obj = {}): Obj => ({ type: 'hysteria2', password: 'hy2-secret', ...extra })
const tuic = (extra: Obj = {}): Obj => ({ type: 'tuic', uuid: uuid(5), password: 'tuic-secret', ...extra })
const SALAMANDER = { type: 'salamander', password: 'salamander-secret' }

/** An inline client as the client card writes it, at 203.0.113.<host>. */
const server = (host: number, port: number, protocol: Obj, extra: Obj = {}): Obj => ({ address: `203.0.113.${host}:${port}`, ...extra, protocol })

/** One working sample per client protocol the forms offer, wrapped the way the server side runs it. */
const CLIENT_SAMPLES: Record<string, Obj> = {
  direct: { protocol: { type: 'direct' } },
  vless: server(10, 8443, vless()),
  vmess: server(11, 8443, vmess()),
  trojan: server(12, 443, inTls({ type: 'trojan', password: 'trojan-secret' })),
  shadowsocks: server(13, 8388, ss2022()),
  snell: server(14, 8388, { type: 'snell', cipher: 'chacha20-ietf-poly1305', password: 'snell-secret' }),
  // Session reuse (spec 28 B7) with values other than the defaults.
  anytls: server(15, 443, inTls({ type: 'anytls', password: 'anytls-secret', idle_session_check_interval_secs: 15, idle_session_timeout_secs: 60, min_idle_session: 2, disable_reuse: false })),
  naiveproxy: server(16, 443, inTls({ type: 'naiveproxy', username: 'naive', password: 'naive-secret' }, { alpn_protocols: ['h2'] })),
  socks: server(17, 1080, { type: 'socks', username: 'user', password: 'socks-secret' }),
  http: server(18, 8080, { type: 'http', username: 'user', password: 'http-secret' }),
  hysteria2: server(30, 443, hysteria2({ obfs: SALAMANDER, hopping: { ports: '443,20000-20100', min_interval_secs: 10, max_interval_secs: 60 } }), { quic_settings: { sni_hostname: SNI } }),
  tuic: server(31, 443, tuic({ udp_relay_mode: 'quic', heartbeat_interval_secs: 15 }), { quic_settings: { sni_hostname: SNI } }),
  wireguard: server(19, 51820, wireguard()),
  portforward: server(20, 8443, { type: 'portforward' }),
  tls: server(21, 443, inTls(vless(), { vision: true })),
  reality: server(22, 443, realityVision()),
  shadowtls: server(23, 443, { type: 'shadowtls', password: 'shadowtls-secret', sni_hostname: SNI, protocol: ss2022() }),
  websocket: server(24, 80, { type: 'websocket', matching_path: '/ws', protocol: vmess() }),
  xhttp: server(25, 443, inTls({ type: 'xhttp', path: '/x', protocol: vless() }, { alpn_protocols: ['h2'] })),
}

/** A SOCKS listener on the first preset port, its `rules` as the routing choice writes them. */
const listener = (rules: Obj[], name = 'edge'): Obj => ({ name, address: '0.0.0.0:20000', protocol: { type: 'socks' }, rules })

const exit = (name: string, host: number) => oneServerExit(name, server(host, 443, realityVision(host)))
const nl = exit('nl', 7)
const de = exit('de', 8)
const fr = exit('fr', 9)
const socksExit = oneServerExit('socks-exit', server(17, 1080, { type: 'socks' }))
/** A group's members as the form writes them (shoes 0.3.7): each its own `{chain: [m]}` alternative. */
const wrap = (...members: unknown[]) => members.map(wrapHop)
// WebSocket early data (spec 28 B6): a listener with a path-mode and a header-mode target, and
// a client that sends it in Sec-WebSocket-Protocol, with the Host it needs.
const wsListener = (targets: Obj[]): Obj => ({ name: 'ws-in', address: '0.0.0.0:20001', protocol: { type: 'websocket', targets }, rules: [{ masks: '0.0.0.0/0', action: 'allow' }] })
const wsClient = (extra: Obj = {}): Obj => ({ type: 'websocket', matching_path: '/ws', matching_headers: { Host: 'cdn.example.com' }, max_early_data: 2048, early_data_header_name: 'Sec-WebSocket-Protocol', ...extra, protocol: vmess() })
const h3Exit = oneServerExit('h3', server(26, 443, { type: 'xhttp', path: '/x', protocol: vless() }, { transport: 'quic', quic_settings: { sni_hostname: SNI } }))

/** A WireGuard listener of one client, its key and values shoes' own to check. */
const wgListener = (n: number, rules: unknown, amnezia: Obj = AMNEZIA): Obj => ({
  name: `awg-${n}`,
  address: `0.0.0.0:2010${n}`,
  protocol: { type: 'wireguard', wireguard_name: `awg-${n}`, private_key: KEY_32, addresses: [`10.77.${n}.1/24`], peers: [{ public_key: OTHER_KEY_32, allowed_ips: [`10.77.${n}.2/32`] }], amnezia },
  rules,
})

const ACCEPTED: Record<string, Obj[]> = {
  'websocket-early-data': [
    wsListener([
      { matching_path: '/ed', max_early_data: 2048, protocol: { type: 'socks' } },
      { matching_path: '/hd', max_early_data: 1024, early_data_header_name: 'X-Early', protocol: { type: 'socks' } },
    ]),
    oneServerExit('ws-ed', server(24, 80, wsClient())),
    // The largest size one header line takes with this header (earlyDataCeiling); 3054 is refused.
    oneServerExit('ws-ed-max', server(27, 80, wsClient({ max_early_data: 3053 }))),
  ],
  'wireguard-amnezia': [
    oneServerExit('awg2', server(19, 51820, amneziawg())),
    oneServerExit('awg3', server(20, 51820, amneziawg({ s1: 14, s2: 14, s3: 14, s4: 14, header_protection_key: OTHER_KEY_32, random_trailers: true, disable_cookies: true, rekey_after_time: '100-140' }))),
  ],
  'wireguard-phobos': [oneServerExit('phobos', server(19, 51820, { ...wireguard(), phobos: { key: 'phobos-secret', masking: 'stun', max_dummy: 64 } }))],
  // Spec 32: a listener with a block rule ahead of a named group of rules and of an exit.
  'wireguard-guarded': [
    nl,
    wgListener(1, withGuard('local', ['block-all'])),
    wgListener(2, withGuard('private', routeThroughExit('nl'))),
    wgListener(3, withGuard('private', undefined)),
  ],
  // Spec 32, stage 4: a docker-amneziawg server and one of its clients' files, as the dialogs import them.
  'wireguard-imported': [
    (await importServer([{ name: 'wg0.conf', text: SERVER_CONF }], { usedPorts: [], existingNames: [], publicOf: async () => '' })).entry,
    oneServerExit('moved', importClient({ name: 'peer_phone.conf', text: CLIENT_CONF }).client),
  ],
  'group-round-robin': [socksExit],
  'group-selector': [
    { client_group: 'pick', type: 'selector', default: 'nl', client_chains: wrap({ name: 'nl', ...server(7, 443, realityVision(7)) }, { name: 'de', ...server(8, 443, realityVision(8)) }) },
  ],
  'group-url-test': [nl, de, { client_group: 'auto', type: 'url-test', url: PROBE, client_chains: wrap('nl', 'de') }],
  // Spec 28, "Verified for this spec": a selector's default and a URL test over wrapped members,
  // direct among them, a one-server exit, and the members the editor keeps as YAML (a named
  // chain, which a selector can pick, and a pool).
  'group-chains': [
    nl,
    de,
    oneServerExit('solo', server(17, 1080, { type: 'socks' })),
    { client_group: 'pick', type: 'selector', default: 'via-nl', client_chains: [...wrap('solo', 'direct'), { name: 'via-nl', chain: ['nl', 'de'] }] },
    { client_group: 'fast', type: 'url-test', url: PROBE, client_chains: wrap('nl', 'de', 'direct') },
    { client_group: 'spread', client_chains: [...wrap('fast'), { chain: [{ pool: ['nl', 'de'] }] }] },
  ],
  'route-exit': [nl, listener(routeThroughExit('nl'))],
  'route-chain': [nl, de, fr, listener(routeThroughChain(['nl', { pool: ['de', 'fr'] }]))],
  ...Object.fromEntries(Object.entries(CLIENT_SAMPLES).map(([type, client]) => [`client-${type}`, [oneServerExit(`${type}-exit`, client)]])),
}

interface Refusal {
  entries: Obj[]
  /** A substring of shoes' error. */
  expect: string
  /** The problem the panel's own rules give for the same reason. */
  messageKey: string
}

const exitKey = (k: string) => `forms.problem.exit.${k}`
const amneziaKey = (k: string) => `forms.problem.amnezia.${k}`
const REFUSED: Record<string, Refusal> = {
  'selector-unnamed-member': {
    entries: [{ client_group: 'pick', type: 'selector', client_chains: wrap(server(7, 443, realityVision(7)), 'direct') }],
    expect: 'inline selector members require explicit names',
    messageKey: exitKey('selectorMemberName'),
  },
  // control/url_test.rs:72-77 and control/selection.rs:150-170 at v0.3.7: a wrapper and a bare
  // name are one member (groups.rs:46-62), so these repeat nl.
  'url-test-duplicate-members': {
    entries: [nl, { client_group: 'auto', type: 'url-test', url: PROBE, client_chains: [...wrap('nl'), 'nl'] }],
    expect: 'url-test requires nonempty, distinct members',
    messageKey: exitKey('membersDistinct'),
  },
  'selector-duplicate-members': {
    entries: [nl, { client_group: 'pick', type: 'selector', client_chains: wrap('nl', 'nl') }],
    expect: 'invalid selector name, membership, or default',
    messageKey: exitKey('membersDistinct'),
  },
  // compiler.rs:211 with composition.rs:63-85: a member chain's hops are checked by position,
  // whether or not anything routes through the group.
  'member-chain-direct-past-hop-0': {
    entries: [nl, { client_group: 'via', client_chains: [{ chain: ['nl', 'direct'] }] }],
    expect: 'Direct connectors can only be used at hop 0',
    messageKey: exitKey('directHop0'),
  },
  cycle: {
    entries: [
      { client_group: 'a', client_chains: wrap('b') },
      { client_group: 'b', client_chains: wrap('a') },
    ],
    expect: 'Circular dependency detected in client groups',
    messageKey: exitKey('cycle'),
  },
  'unknown-reference': {
    entries: [{ client_group: 'auto', client_chains: wrap('nl', 'nope') }, nl],
    expect: "references unknown group 'nope'",
    messageKey: exitKey('unknownGroup'),
  },
  'direct-past-hop-0': {
    entries: [nl, listener(routeThroughChain(['nl', 'direct']))],
    expect: 'Direct connectors can only be used at hop 0',
    messageKey: exitKey('directHop0'),
  },
  'wireguard-past-hop-0': {
    entries: [nl, oneServerExit('wg', server(19, 51820, wireguard())), listener(routeThroughChain(['nl', 'wg']))],
    expect: 'WireGuard is only supported at hop 0',
    messageKey: exitKey('wireguardHop0'),
  },
  // quic_client/mod.rs:28-42 (compiler.rs:242): a native QUIC client only at hop 0.
  'hysteria2-past-hop-0': {
    entries: [nl, oneServerExit('hy', server(30, 443, hysteria2())), listener(routeThroughChain(['nl', 'hy']))],
    expect: 'native QUIC clients require transport: quic at hop 0',
    messageKey: exitKey('nativeQuicHop0'),
  },
  'tuic-member-past-hop-0': {
    entries: [nl, { client_group: 'via', client_chains: [{ chain: ['nl', { name: 'tu', ...server(31, 443, tuic()) }] }] }],
    expect: 'native QUIC clients require transport: quic at hop 0',
    messageKey: exitKey('nativeQuicHop0'),
  },
  'hysteria2-over-tcp': {
    entries: [oneServerExit('hy', server(30, 443, hysteria2(), { transport: 'tcp' }))],
    expect: 'native QUIC clients require transport: quic at hop 0 without TCP settings',
    messageKey: exitKey('nativeQuicTransport'),
  },
  'hysteria2-inside-tls': {
    entries: [oneServerExit('hy', server(30, 443, inTls(hysteria2())))],
    expect: 'native QUIC cannot be used as an inner proxy protocol',
    messageKey: exitKey('wrapTopLevel'),
  },
  'hysteria2-hopping-ports': {
    entries: [oneServerExit('hy', server(30, 443, hysteria2({ hopping: { ports: '3-1' } })))],
    expect: 'invalid HY2 hopping ports',
    messageKey: exitKey('hoppingPorts'),
  },
  'hysteria2-hopping-interval': {
    entries: [oneServerExit('hy', server(30, 443, hysteria2({ hopping: { ports: '443', interval_secs: 30, min_interval_secs: 10 } })))],
    expect: 'HY2 hopping requires interval_secs',
    messageKey: exitKey('hoppingInterval'),
  },
  'hysteria2-password-control': {
    entries: [oneServerExit('hy', server(30, 443, hysteria2({ password: 'bad\nsecret' })))],
    expect: 'invalid HY2 auth header',
    messageKey: exitKey('hy2Password'),
  },
  'tuic-uuid': {
    entries: [oneServerExit('tu', server(31, 443, tuic({ uuid: 'named-user' })))],
    expect: 'TUIC requires a hexadecimal UUID',
    messageKey: exitKey('tuicUuid'),
  },
  // websocket/early_data.rs:76-170 at v0.3.7.
  'ws-early-data-header-without-size': {
    entries: [oneServerExit('ws-ed', server(24, 80, wsClient({ max_early_data: 0 })))],
    expect: 'early_data_header_name requires max_early_data > 0',
    messageKey: 'forms.problem.earlyData.headerNeedsMax',
  },
  'ws-early-data-client-without-host': {
    entries: [oneServerExit('ws-ed', server(24, 80, wsClient({ matching_headers: undefined })))],
    expect: 'WebSocket early data requires matching_headers.Host',
    messageKey: 'forms.problem.earlyData.clientHost',
  },
  'ws-early-data-reserved-header': {
    entries: [oneServerExit('ws-ed', server(24, 80, wsClient({ early_data_header_name: 'Upgrade' })))],
    expect: 'reserved WebSocket early data header',
    messageKey: 'forms.problem.earlyData.headerReserved',
  },
  'ws-early-data-too-large': {
    entries: [oneServerExit('ws-ed', server(24, 80, wsClient({ max_early_data: 3054 })))],
    expect: 'WebSocket early data limit exceeds HTTP line budget',
    messageKey: 'forms.problem.earlyData.tooLarge',
  },
  'ws-early-data-path-mode-without-path': {
    entries: [wsListener([{ max_early_data: 2048, protocol: { type: 'socks' } }])],
    expect: 'WebSocket path early data requires matching_path',
    messageKey: 'forms.problem.earlyData.pathModeNeedsPath',
  },
  'ws-early-data-path-mode-query': {
    entries: [wsListener([{ matching_path: '/ed?x=1', max_early_data: 2048, protocol: { type: 'socks' } }])],
    expect: 'WebSocket path early data does not support query strings',
    messageKey: 'forms.problem.earlyData.pathQuery',
  },
  // gotatun's amnezia/config.rs at the revision shoes panel-0.3.8-3 builds on.
  'amnezia-headers-overlap': {
    entries: [oneServerExit('awg', server(19, 51820, amneziawg({ h2: '150-250' })))],
    expect: 'header ranges overlap',
    messageKey: amneziaKey('headersOverlap'),
  },
  'amnezia-junk-sizes': {
    entries: [oneServerExit('awg', server(19, 51820, amneziawg({ jmin: 90 })))],
    expect: 'junk min 90 exceeds junk max 80',
    messageKey: amneziaKey('junkSizes'),
  },
  'amnezia-prefix-too-short': {
    entries: [wgListener(1, ['allow-all-direct'], { ...AMNEZIA, s4: 11, header_protection_key: OTHER_KEY_32 })],
    expect: 'S4 padding 11 is below the header-protection minimum 12',
    messageKey: amneziaKey('prefixTooShort'),
  },
  'amnezia-signature-tag': {
    entries: [wgListener(1, ['allow-all-direct'], { ...AMNEZIA, i1: '<r 8><x 1>' })],
    expect: 'unsupported CPS tag',
    messageKey: amneziaKey('signature'),
  },
  'amnezia-with-phobos': {
    entries: [oneServerExit('both', server(19, 51820, { ...amneziawg(), phobos: { key: 'phobos-secret' } }))],
    expect: 'WireGuard',
    messageKey: amneziaKey('withPhobos'),
  },
  'xhttp-h3-past-hop-0': {
    entries: [nl, h3Exit, listener(routeThroughChain(['nl', 'h3']))],
    expect: 'XHTTP H3 is only supported at hop 0',
    messageKey: exitKey('xhttpH3Hop0'),
  },
  'inline-client-name-clash': {
    // A listener named like an exit's inline client (renamed on its card): one controller name, claimed twice.
    entries: [{ client_group: 'nl', client_chains: wrap({ name: 'edge', ...server(7, 443, realityVision(7)) }) }, listener(routeThroughExit('nl'))],
    expect: 'invalid or duplicate control name: edge',
    messageKey: exitKey('clientNameTaken'),
  },
  // catalog.rs:205-216: DIRECT, REJECT and GLOBAL are the controller's own names.
  'reserved-group-name': {
    entries: [{ client_group: 'GLOBAL', client_chains: wrap('direct') }],
    expect: 'invalid or duplicate control name: GLOBAL',
    messageKey: 'forms.problem.nameReserved',
  },
  'reserved-listener-name': {
    entries: [nl, listener(routeThroughExit('nl'), 'REJECT')],
    expect: 'invalid or duplicate control name: REJECT',
    messageKey: 'forms.problem.nameReserved',
  },
  'reserved-inline-name': {
    entries: [{ client_group: 'nl', client_chains: wrap({ name: 'DIRECT', ...server(7, 443, realityVision(7)) }) }],
    expect: 'invalid or duplicate control name: DIRECT',
    messageKey: 'forms.problem.nameReserved',
  },
  // validate.rs:98-101 and :153-160: `direct` is a built-in group.
  'direct-group-name': {
    entries: [oneServerExit('direct', server(7, 443, realityVision(7)))],
    expect: 'client group already exists: direct',
    messageKey: exitKey('directReserved'),
  },
}

/** Each entry as a panel row, so the pages' own helpers read them. */
function rowsOf(entries: Obj[]): EntryRow[] {
  return entries.map((entry, i) => ({ source: 'panel', id: i + 1, index: i, kind: 'client_group' in entry ? 'client_group' : 'server', enabled: true, note: '', entry }) as EntryRow)
}

/** The problems the form shows for each entry, opened against the others (as EntryForm puts them together). */
function panelProblems(entries: Obj[]): FieldProblem[] {
  const rows = rowsOf(entries)
  return rows.flatMap((row) => {
    const e = row.entry as Obj
    const others = rows.filter((r) => r !== row)
    const groups = clientGroups(others)
    const taken = namesInUse(rows, rowKey(row))
    const names = nameRules(e, 'client_group' in e, taken)
    if ('client_group' in e) return [...clientGroupRules(e, groups, taken), ...validateEntry(e, 'client_group'), ...names]
    return [...fieldRules(e), ...routeProblems(e.rules, groups, 'rules'), ...validateEntry(e), ...names]
  })
}

const sorted = (entries: Obj[]) => entries.map((e) => sortKeys(e, { $ref: `#/$defs/${'client_group' in e ? 'clientGroupEntry' : 'serverEntry'}` }, schema))

describe('exit fixtures', () => {
  it('has an accepted fixture per group type, routing mode and client protocol', () => {
    expect(Object.keys(CLIENT_SAMPLES)).toHaveLength(19)
    expect(Object.keys(ACCEPTED)).toHaveLength(30)
  })

  it('writes every group with wrapped client_chains, never client_proxies', () => {
    const groups = [...Object.values(ACCEPTED), ...Object.values(REFUSED).map((r) => r.entries)].flat().filter((e) => 'client_group' in e)
    for (const g of groups) {
      expect(g, g.client_group).not.toHaveProperty('client_proxies')
      expect(Array.isArray(g.client_chains), g.client_group).toBe(true)
    }
  })

  for (const [id, entries] of Object.entries(ACCEPTED)) {
    it(`${id}: the schema and the panel's rules accept it`, () => {
      expect(panelProblems(entries)).toEqual([])
    })
  }

  for (const [id, refusal] of Object.entries(REFUSED)) {
    it(`${id}: the panel flags it for shoes' reason, and only that`, () => {
      const keys = new Set(panelProblems(refusal.entries).map((p) => p.messageKey))
      keys.delete('forms.problem.nameTaken') // the name clash also flags the listener's own name
      expect([...keys]).toEqual([refusal.messageKey])
    })
  }

  it('writes the fixtures the sidecar checks with shoes', () => {
    const files = new Map<string, string>()
    for (const [id, entries] of Object.entries(ACCEPTED)) files.set(join(ACCEPTED_DIR, `${id}.json`), `${JSON.stringify(sorted(entries), null, 2)}\n`)
    for (const [id, r] of Object.entries(REFUSED)) {
      files.set(join(REFUSED_DIR, `${id}.json`), `${JSON.stringify({ entries: sorted(r.entries), expect: r.expect }, null, 2)}\n`)
    }
    const update = !!process.env.UPDATE_EXIT_FIXTURES
    const stale: string[] = []
    for (const dir of [ACCEPTED_DIR, REFUSED_DIR]) {
      if (update && !existsSync(dir)) mkdirSync(dir, { recursive: true })
      for (const name of existsSync(dir) ? readdirSync(dir) : []) {
        const file = join(dir, name)
        if (files.has(file)) continue
        if (update) rmSync(file)
        else stale.push(file)
      }
    }
    for (const [file, text] of files) {
      if (existsSync(file) && readFileSync(file, 'utf8') === text) continue
      if (update) writeFileSync(file, text)
      else stale.push(file)
    }
    expect(stale).toEqual([])
  })
})
