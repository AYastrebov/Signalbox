import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import shoes from '../../../../schema/shoes-config.v0.3.7.json'
import { clientGroups, oneServerExit } from '../../components/exits/exit-info'
import { routeProblems, routeThroughChain, routeThroughExit } from '../../components/forms/RouteChoice.vue'
import { namesInUse, rowKey } from '../../components/listeners/listener-info'
import { sortKeys, type Schema } from '../../lib/schema-walk'
import type { EntryRow } from '../../types/hub'
import { clientGroupRules, nameRules } from '../exit-rules'
import { fieldRules, type FieldProblem } from '../rules'
import { validateEntry } from '../validate'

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

/** An inline client as the client card writes it, at 203.0.113.<host>. */
const server = (host: number, port: number, protocol: Obj, extra: Obj = {}): Obj => ({ address: `203.0.113.${host}:${port}`, ...extra, protocol })

/** One working sample per client protocol of shoes 0.3.6, wrapped the way the server side runs it. */
const CLIENT_SAMPLES: Record<string, Obj> = {
  direct: { protocol: { type: 'direct' } },
  vless: server(10, 8443, vless()),
  vmess: server(11, 8443, vmess()),
  trojan: server(12, 443, inTls({ type: 'trojan', password: 'trojan-secret' })),
  shadowsocks: server(13, 8388, ss2022()),
  snell: server(14, 8388, { type: 'snell', cipher: 'chacha20-ietf-poly1305', password: 'snell-secret' }),
  anytls: server(15, 443, inTls({ type: 'anytls', password: 'anytls-secret' })),
  naiveproxy: server(16, 443, inTls({ type: 'naiveproxy', username: 'naive', password: 'naive-secret' }, { alpn_protocols: ['h2'] })),
  socks: server(17, 1080, { type: 'socks', username: 'user', password: 'socks-secret' }),
  http: server(18, 8080, { type: 'http', username: 'user', password: 'http-secret' }),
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
const h3Exit = oneServerExit('h3', server(26, 443, { type: 'xhttp', path: '/x', protocol: vless() }, { transport: 'quic', quic_settings: { sni_hostname: SNI } }))

const ACCEPTED: Record<string, Obj[]> = {
  'group-round-robin': [socksExit],
  'group-selector': [
    { client_group: 'pick', type: 'selector', default: 'nl', client_proxies: [{ name: 'nl', ...server(7, 443, realityVision(7)) }, { name: 'de', ...server(8, 443, realityVision(8)) }] },
  ],
  'group-url-test': [nl, de, { client_group: 'auto', type: 'url-test', url: PROBE, client_proxies: ['nl', 'de'] }],
  'group-fallback': [nl, { client_group: 'safe', type: 'fallback', health_check: { url: PROBE, interval_secs: 300 }, client_proxies: ['nl', 'direct'] }],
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
const REFUSED: Record<string, Refusal> = {
  'selector-unnamed-member': {
    entries: [{ client_group: 'pick', type: 'selector', client_proxies: [server(7, 443, realityVision(7)), 'direct'] }],
    expect: 'inline selector members require explicit names',
    messageKey: exitKey('selectorMemberName'),
  },
  'fallback-duplicate-members': {
    entries: [nl, { client_group: 'safe', type: 'fallback', health_check: { url: PROBE, interval_secs: 300 }, client_proxies: ['nl', 'nl'] }],
    expect: 'fallback members must be nonempty and distinct',
    messageKey: exitKey('membersDistinct'),
  },
  cycle: {
    entries: [
      { client_group: 'a', client_proxies: ['b'] },
      { client_group: 'b', client_proxies: ['a'] },
    ],
    expect: 'Circular dependency detected in client groups',
    messageKey: exitKey('cycle'),
  },
  'unknown-reference': {
    entries: [{ client_group: 'auto', client_proxies: ['nl', 'nope'] }, nl],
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
  'xhttp-h3-past-hop-0': {
    entries: [nl, h3Exit, listener(routeThroughChain(['nl', 'h3']))],
    expect: 'XHTTP H3 is only supported at hop 0',
    messageKey: exitKey('xhttpH3Hop0'),
  },
  'inline-client-name-clash': {
    // A listener named like an exit's inline client (renamed on its card): one controller name, claimed twice.
    entries: [{ client_group: 'nl', client_proxies: [{ name: 'edge', ...server(7, 443, realityVision(7)) }] }, listener(routeThroughExit('nl'))],
    expect: 'invalid or duplicate control name: edge',
    messageKey: exitKey('clientNameTaken'),
  },
  // catalog.rs:205-216: DIRECT, REJECT and GLOBAL are the controller's own names.
  'reserved-group-name': {
    entries: [{ client_group: 'GLOBAL', client_proxies: ['direct'] }],
    expect: 'invalid or duplicate control name: GLOBAL',
    messageKey: 'forms.problem.nameReserved',
  },
  'reserved-listener-name': {
    entries: [nl, listener(routeThroughExit('nl'), 'REJECT')],
    expect: 'invalid or duplicate control name: REJECT',
    messageKey: 'forms.problem.nameReserved',
  },
  'reserved-inline-name': {
    entries: [{ client_group: 'nl', client_proxies: [{ name: 'DIRECT', ...server(7, 443, realityVision(7)) }] }],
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

// shoes 0.3.7 refuses these 0.3.6 shapes (fallback groups, health_check), and so does the 0.3.7
// schema. Spec 28 drops both fixtures; their committed files stay as they are until Task 10
// (spec 28) regenerates the fixtures and the counts e2e_config.rs asserts.
const UNTIL_TASK_10 = new Set(['group-fallback', 'fallback-duplicate-members'])

describe('exit fixtures', () => {
  it('has an accepted fixture per group type, routing mode and client protocol', () => {
    expect(Object.keys(CLIENT_SAMPLES)).toHaveLength(17)
    expect(Object.keys(ACCEPTED)).toHaveLength(23)
  })

  for (const [id, entries] of Object.entries(ACCEPTED)) {
    if (UNTIL_TASK_10.has(id)) {
      it.todo(`${id}: the schema and the panel's rules accept it (until Task 10, spec 28)`)
      continue
    }
    it(`${id}: the schema and the panel's rules accept it`, () => {
      expect(panelProblems(entries)).toEqual([])
    })
  }

  for (const [id, refusal] of Object.entries(REFUSED)) {
    if (UNTIL_TASK_10.has(id)) {
      it.todo(`${id}: the panel flags it for shoes' reason, and only that (until Task 10, spec 28)`)
      continue
    }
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
        if (files.has(file) || UNTIL_TASK_10.has(name.replace(/\.json$/, ''))) continue
        if (update) rmSync(file)
        else stale.push(file)
      }
    }
    for (const [file, text] of files) {
      if (UNTIL_TASK_10.has(basename(file, '.json'))) continue
      if (existsSync(file) && readFileSync(file, 'utf8') === text) continue
      if (update) writeFileSync(file, text)
      else stale.push(file)
    }
    expect(stale).toEqual([])
  })
})
