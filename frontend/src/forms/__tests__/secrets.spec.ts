import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  ACME_CHALLENGE_FIELDS,
  CACHE_FIELDS,
  CERT_SOURCE_FIELDS,
  CLIENT_FIELDS,
  CLIENT_GROUP_FIELDS,
  CLIENT_PROTOCOLS,
  CLIENT_QUIC_SETTINGS_FIELDS,
  DNS_GROUP_FIELDS,
  DNS_SERVER_FIELDS,
  FAKE_IP_FIELDS,
  GLOBAL_LIMIT_FIELDS,
  LISTENER_FIELDS,
  PEM_FIELDS,
  PHOBOS_FIELDS,
  QUIC_SETTINGS_FIELDS,
  REALITY_TARGET_FIELDS,
  RULE_FIELDS,
  RULE_GROUP_FIELDS,
  RULE_SOURCE_FIELDS,
  RULE_SOURCE_GROUP_FIELDS,
  SERVER_PROTOCOLS,
  SHADOWTLS_LOCAL_FIELDS,
  SHADOWTLS_REMOTE_FIELDS,
  SHADOWTLS_TARGET_FIELDS,
  TLS_TARGET_FIELDS,
  TUN_FIELDS,
  WG_PEER_FIELDS,
  WS_TARGET_FIELDS,
  TCP_SETTINGS_FIELDS,
  H2MUX_FIELDS,
  XHTTP_LIMITS_FIELDS,
  XHTTP_POOL_FIELDS,
  RESOURCE_LIMITS_FIELDS,
  ENCRYPTION_LIMITS_FIELDS,
  SS_LAYER_FIELDS,
  AMNEZIA_FIELDS,
  ANYTLS_USER_FIELDS,
  NAIVE_USER_FIELDS,
  HY2_OBFS_FIELDS,
  HY2_HOPPING_FIELDS,
  REMOTE_SOURCE_FIELDS,
  RULE_DOWNLOAD_FIELDS,
  type FieldSpec,
} from '../registry'
import { SECRET_KEYS, isSecret, maskSecrets, registryFieldLists } from '../secrets'

// Every field list the registry exports, gathered here on its own, so a list secrets.ts forgets
// fails the walk below.
const LISTS: FieldSpec[][] = [
  ...[...SERVER_PROTOCOLS, ...CLIENT_PROTOCOLS].flatMap((p) => [p.fields.server, p.fields.client]),
  LISTENER_FIELDS, TLS_TARGET_FIELDS, REALITY_TARGET_FIELDS, QUIC_SETTINGS_FIELDS, SHADOWTLS_TARGET_FIELDS,
  SHADOWTLS_REMOTE_FIELDS, SHADOWTLS_LOCAL_FIELDS, WS_TARGET_FIELDS, WG_PEER_FIELDS, TUN_FIELDS, CLIENT_FIELDS,
  CLIENT_QUIC_SETTINGS_FIELDS, CLIENT_GROUP_FIELDS, RULE_GROUP_FIELDS, RULE_SOURCE_GROUP_FIELDS, RULE_FIELDS,
  RULE_SOURCE_FIELDS, REMOTE_SOURCE_FIELDS, RULE_DOWNLOAD_FIELDS, DNS_GROUP_FIELDS, DNS_SERVER_FIELDS, FAKE_IP_FIELDS, CERT_SOURCE_FIELDS.files,
  CERT_SOURCE_FIELDS.acme, ACME_CHALLENGE_FIELDS, PEM_FIELDS, GLOBAL_LIMIT_FIELDS, CACHE_FIELDS,
  // The nested groups under a field (registry/nested.ts).
  TCP_SETTINGS_FIELDS, H2MUX_FIELDS, XHTTP_LIMITS_FIELDS, XHTTP_POOL_FIELDS, RESOURCE_LIMITS_FIELDS,
  ENCRYPTION_LIMITS_FIELDS, SS_LAYER_FIELDS.server, SS_LAYER_FIELDS.client, ANYTLS_USER_FIELDS, NAIVE_USER_FIELDS,
  HY2_OBFS_FIELDS, HY2_HOPPING_FIELDS, AMNEZIA_FIELDS, PHOBOS_FIELDS,
]
const all = LISTS.flat()
const label = (n: number) => `[hidden ${n}]`

describe('the secret rule', () => {
  it('covers every registry list', () => {
    expect(new Set(registryFieldLists().flat())).toEqual(new Set(all))
  })

  it('marks every field the registry edits with the secret widget', () => {
    const secret = all.filter((f) => f.widget === 'secret')
    expect(secret.length).toBeGreaterThan(10)
    for (const f of secret) expect(isSecret(['protocol', f.key], 'x', {}), f.key).toBe(true)
  })

  it('marks generated private keys, seeds, passwords and UUIDs, not short IDs', () => {
    for (const f of all.filter((x) => x.widget === 'generate')) {
      expect(isSecret(['protocol', f.key], 'x', {}), `${f.key} (${f.generate})`).toBe(f.generate !== 'short-id')
    }
    for (const key of ['private_key', 'pre_shared_key', 'password', 'mldsa65_seed', 'user_id', 'uuid', 'decryption', 'secret']) {
      expect(SECRET_KEYS.has(key), key).toBe(true)
    }
  })

  it('leaves public halves and plain settings visible', () => {
    for (const key of ['public_key', 'short_ids', 'short_id', 'encryption', 'username', 'name', 'address', 'cert', 'key', 'path']) {
      expect(isSecret(['protocol', key], 'x', {}), key).toBe(false)
    }
  })

  it('marks a PEM entry’s data, and only a PEM entry’s', () => {
    expect(isSecret(['data'], '-----BEGIN CERTIFICATE-----', { pem: 'site', data: '…' })).toBe(true)
    expect(isSecret(['data'], 'x', { name: 'other' })).toBe(false)
  })

  it('marks an inline private key wherever it sits, not a path or a certificate', () => {
    const key = '-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----\n'
    expect(isSecret(['protocol', 'tls_targets', 'a', 'key'], key, {})).toBe(true)
    expect(isSecret(['protocol', 'tls_targets', 'a', 'key'], '-----BEGIN EC PRIVATE KEY-----\n', {})).toBe(true)
    expect(isSecret(['protocol', 'tls_targets', 'a', 'key'], '/etc/ssl/key.pem', {})).toBe(false)
    expect(isSecret(['cert'], '-----BEGIN CERTIFICATE-----\n', {})).toBe(false)
  })

  it('marks a URL with credentials or a query, not a plain one', () => {
    const at = ['rules', 0, 'url']
    expect(isSecret(at, 'https://lists.example/geo.srs?token=abc', {})).toBe(true)
    expect(isSecret(at, 'https://me:pw@lists.example/geo.srs', {})).toBe(true)
    expect(isSecret(at, 'https://lists.example/geo.srs', {})).toBe(false)
    expect(isSecret(['directory_url'], 'https://acme.example/dir?x=1', {})).toBe(false)
  })

  it('marks AmneziaWG’s header protection key and Phobos’s key, not another key', () => {
    expect(isSecret(['protocol', 'amnezia', 'header_protection_key'], '1a1a', {})).toBe(true)
    expect(isSecret(['protocol', 'amnezia', 'h1'], '100-200', {})).toBe(false)
    expect(isSecret(['client_chains', 0, 'protocol', 'phobos', 'key'], 'k', {})).toBe(true)
    expect(isSecret(['client_chains', 0, 'protocol', 'phobos', 'masking'], 'stun', {})).toBe(false)
  })

  it('marks users lists’ passwords', () => {
    expect(isSecret(['protocol', 'users', 0, 'password'], 'p', {})).toBe(true)
    expect(isSecret(['protocol', 'users', 0, 'name'], 'alice', {})).toBe(false)
  })
})

const PEM = '-----BEGIN PRIVATE KEY-----\nMIIEsecretpem\n-----END PRIVATE KEY-----\n'
const file = (pw: string, wg: string, pem = PEM) =>
  [
    '# managed: 1',
    '- name: main',
    '  address: 0.0.0.0:443',
    '  protocol:',
    '    type: shadowsocks',
    '    cipher: 2022-blake3-aes-256-gcm',
    `    password: ${pw} # comment kept`,
    '# managed: 2',
    '- name: wg',
    '  address: 0.0.0.0:51820',
    '  protocol:',
    '    type: wireguard',
    `    private_key: ${wg}`,
    '    peers:',
    '      - public_key: PUBLICKEYvisible=',
    '        pre_shared_key: PSKsecret=',
    '# managed: 3',
    '- pem: site',
    '  data: |',
    ...pem.trimEnd().split('\n').map((l) => `    ${l}`),
    '- name: after',
    '',
  ].join('\n')

describe('maskSecrets', () => {
  it('hides every secret on both sides and keeps everything else', () => {
    const m = maskSecrets(file('pw-old', 'WGold='), file('pw-new', 'WGold='), label)
    for (const text of [m.base, m.next]) {
      for (const s of ['pw-old', 'pw-new', 'WGold=', 'PSKsecret=', 'MIIEsecretpem', 'BEGIN PRIVATE']) expect(text).not.toContain(s)
      expect(text).toContain('PUBLICKEYvisible=')
      expect(text).toContain('# comment kept')
      expect(text).toContain('- name: after')
    }
    expect(m.hidden).toBe(8)
  })

  it('keeps an unchanged secret’s line the same and gives a changed one a different line', () => {
    const m = maskSecrets(file('pw-old', 'WGold='), file('pw-new', 'WGold='), label)
    const lines = (t: string, key: string) => t.split('\n').find((l) => l.includes(`${key}:`))
    expect(lines(m.base, 'password')).not.toBe(lines(m.next, 'password'))
    expect(lines(m.base, 'private_key')).toBe(lines(m.next, 'private_key'))
    expect(lines(m.base, 'pre_shared_key')).toBe(lines(m.next, 'pre_shared_key'))
    expect(lines(m.base, 'data')).toBe(lines(m.next, 'data'))
    // The secret's line stays where it was.
    expect(m.next.split('\n')[6]).toBe('    password: [hidden 5] # comment kept')
  })

  it('folds a PEM to one line and marks a changed one', () => {
    const other = '-----BEGIN PRIVATE KEY-----\nMIIEother\n-----END PRIVATE KEY-----\n'
    const m = maskSecrets(file('p', 'w'), file('p', 'w', other), label)
    expect(m.next).not.toContain('MIIEother')
    const data = (t: string) => t.split('\n').find((l) => l.startsWith('  data:'))
    expect(data(m.base)).not.toBe(data(m.next))
    expect(m.next).toContain('\n- name: after\n')
  })

  it('hides secrets in text the parser refuses, line by line', () => {
    const broken = 'password: hunter2\n  bad: [\ndata: |\n  -----BEGIN PRIVATE KEY-----\n  abc\n  -----END PRIVATE KEY-----\nname: x\n'
    const m = maskSecrets('', broken, label)
    expect(m.next).not.toContain('hunter2')
    expect(m.next).not.toContain('abc')
    expect(m.next).toContain('name: x')
  })

  it('hides AmneziaWG’s and Phobos’s keys, parsed or not', () => {
    const text = [
      '- client_group: vpn',
      '  client_chains:',
      '    - protocol:',
      '        type: wireguard',
      '        phobos:',
      '          masking: stun',
      '',
      '          key: phobos-secret',
      '        mtu: 1400',
      '- address: 0.0.0.0:51820',
      '  protocol:',
      '    amnezia:',
      '      jc: 3',
      '      header_protection_key: hpk-secret',
      '- name: tls',
      '  key: /etc/ssl/key.pem',
      '',
    ].join('\n')
    for (const t of [text, `${text}  bad: [\n`]) {
      const m = maskSecrets('', t, label).next
      expect(m).not.toContain('phobos-secret')
      expect(m).not.toContain('hpk-secret')
      for (const kept of ['masking: stun', 'mtu: 1400', 'jc: 3', 'key: /etc/ssl/key.pem']) expect(m).toContain(kept)
    }
    const flow = maskSecrets('', 'phobos: {key: phobos-secret}\nbad: [\n', label).next
    expect(flow).not.toContain('phobos-secret')
  })

  it('hides a list URL’s token, parsed or not', () => {
    const text = 'rule_source_group: lists\nrules:\n  - url: https://lists.example/a.srs?token=abc\n    download: {}\n  - url: https://lists.example/b.srs\n'
    const m = maskSecrets('', text, label)
    expect(m.next).not.toContain('token=abc')
    expect(m.next).toContain('url: https://lists.example/b.srs')
    const broken = `${text}  bad: [\n`
    const b = maskSecrets('', broken, label)
    expect(b.next).not.toContain('token=abc')
    expect(b.next).toContain('url: https://lists.example/b.srs')
  })
})

// The hub masks secrets for read-only API tokens (spec 30) by this same rule. It embeds the key
// list and checks its decisions against these cases (`sidecar/src/secrets.rs`), so both files
// must stay current. Regenerate with `npm run gen:secret-keys`.
describe('the files the hub reads', () => {
  const schemaDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../schema')
  const pemKey = '-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----\n'
  const server = { name: 's', address: '0.0.0.0:443', protocol: { type: 'trojan', password: 'p' } }
  const pem = { pem: 'a', data: pemKey }
  type Case = { path: Array<string | number>; value: unknown; entry: unknown }
  const cases: Case[] = [
    ...[...SECRET_KEYS].sort().map((k) => ({ path: ['protocol', k], value: 'v', entry: server })),
    ...['name', 'address', 'type', 'short_id', 'public_key', 'encryption', 'sni', 'path', 'server_name'].map((k) => ({
      path: ['protocol', k],
      value: 'v',
      entry: server,
    })),
    { path: ['protocol', 'password'], value: '', entry: server },
    { path: ['protocol', 'password'], value: null, entry: server },
    { path: ['protocol', 'password'], value: 7, entry: server },
    { path: ['data'], value: pemKey, entry: pem },
    { path: ['data'], value: 'plain', entry: pem },
    { path: ['data'], value: 'plain', entry: { name: 'x' } },
    { path: ['protocol', 'users', 0, 'data'], value: 'plain', entry: pem },
    { path: ['protocol', 'tls_targets', 'a', 'key'], value: pemKey, entry: server },
    { path: ['note'], value: '-----BEGIN EC PRIVATE KEY-----\nx', entry: server },
    { path: ['cert'], value: '-----BEGIN CERTIFICATE-----\nx', entry: server },
    { path: ['protocol', 'tls_targets', 'a', 'key'], value: '/etc/ssl/key.pem', entry: server },
    { path: ['client_chains', 0, 'protocol', 'phobos', 'key'], value: 'k', entry: server },
    { path: ['client_chains', 0, 'protocol', 'phobos', 'masking'], value: 'stun', entry: server },
    { path: ['protocol', 'amnezia', 'header_protection_key'], value: '1a1a', entry: server },
    { path: ['protocol', 'amnezia', 'h1'], value: '100-200', entry: server },
    { path: ['rules', 0, 'url'], value: 'https://lists.example/a.srs?token=t', entry: server },
    { path: ['rules', 0, 'url'], value: 'https://u:p@lists.example/a.srs', entry: server },
    { path: ['rules', 0, 'url'], value: 'https://lists.example/a.srs', entry: server },
    { path: ['rules', 0, 'url'], value: 'https://lists.example/a?', entry: server },
    { path: ['directory_url'], value: 'https://acme.example/dir?x=1', entry: server },
  ]

  function check(file: string, text: string) {
    const path = resolve(schemaDir, file)
    const current = existsSync(path) ? readFileSync(path, 'utf8') : null
    if (current !== text && process.env.UPDATE_SECRET_KEYS) writeFileSync(path, text)
    else expect(current, `${file} is stale: run npm run gen:secret-keys`).toBe(text)
  }

  it('secret-keys.json is the registry’s list', () => {
    check('secret-keys.json', `${JSON.stringify({ keys: [...SECRET_KEYS].sort() }, null, 2)}\n`)
  })

  it('secret-cases.json holds the rule’s decisions', () => {
    const decided = cases.map((c) => ({ ...c, secret: isSecret(c.path, c.value, c.entry) }))
    check('secret-cases.json', `${JSON.stringify(decided, null, 2)}\n`)
  })
})
