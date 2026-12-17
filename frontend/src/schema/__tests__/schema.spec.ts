/// <reference types="node" />
// Contract test: the editor's JSON Schema must accept every example config
// shipped with the pinned shoes release. Schema errors are hints in the
// editor; `shoes check` stays authoritative, so the schema must never flag a
// config that shoes accepts.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import Ajv2020 from 'ajv/dist/2020'
import { parse } from 'yaml'

const root = join(import.meta.dirname, '../../../..')

const pins = readFileSync(join(root, 'deploy/shoes-pins.env'), 'utf8')
const pinnedVersion = pins.match(/^SHOES_VERSION=(\S+)$/m)?.[1] ?? ''

const schemaFile = join(root, `schema/shoes-config.${pinnedVersion}.json`)
const schema = JSON.parse(readFileSync(schemaFile, 'utf8')) as Record<string, unknown>

const fixtureDir = join(root, `schema/fixtures/shoes-${pinnedVersion}`)

// Every examples/*.yaml at the pinned tag is a shoes config (a top-level
// sequence of entries), so nothing is skipped. If a release ships a YAML file
// in examples/ that isn't a config, list it here with the reason.
const SKIP: Record<string, string> = {}

const fixtures = readdirSync(fixtureDir)
  .filter((name) => /\.ya?ml$/.test(name) && !(name in SKIP))
  .sort()

describe('shoes config schema', () => {
  it('matches the pinned shoes version', () => {
    expect(pinnedVersion).not.toBe('')
    expect(schema['x-shoes-version']).toBe(pinnedVersion)
  })

  it('has every example from the shoes release', () => {
    // panel-0.3.8-6 ships 65: upstream 0.3.8's 62, two for AmneziaWG and one for Phobos.
    expect(fixtures.length).toBeGreaterThanOrEqual(65)
  })

  it('gives a TUN and WireGuard the 128 KiB TCP buffer default', () => {
    const defs = schema.$defs as Record<string, { properties: Record<string, { default?: unknown }> }>
    expect(defs.resourceLimits.properties.tcp_buffer_size.default).toBe(131072)
    expect(JSON.stringify(defs.tunEntry)).toContain('"#/$defs/resourceLimits"')
  })

  it('describes every property for hover', () => {
    const defs = schema.$defs as Record<string, Record<string, unknown>>
    const missing: string[] = []
    const walk = (node: unknown, path: string): void => {
      if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${path}/${i}`))
      if (!node || typeof node !== 'object') return
      const obj = node as Record<string, unknown>
      for (const [key, prop] of Object.entries((obj.properties ?? {}) as Record<string, unknown>)) {
        if (prop === true || typeof prop !== 'object' || prop === null) continue
        const p = prop as Record<string, unknown>
        const target = typeof p.$ref === 'string' ? defs[p.$ref.replace('#/$defs/', '')] : undefined
        // A `const` inside a oneOf branch narrows a property described on the parent.
        if (!p.description && !target?.description && !('const' in p)) missing.push(`${path}/properties/${key}`)
      }
      // `if` and `not` only test values; they aren't what an editor hovers.
      for (const [key, child] of Object.entries(obj)) if (key !== 'if' && key !== 'not') walk(child, `${path}/${key}`)
    }
    walk(schema, '#')
    expect(missing).toEqual([])
  })

  const validate = new Ajv2020({ strict: false, allErrors: true }).compile(schema)

  it.each(fixtures)('%s validates', (name) => {
    const config: unknown = parse(readFileSync(join(fixtureDir, name), 'utf8'))
    validate(config)
    expect(validate.errors ?? null).toBeNull()
  })

  // Each of these fails the pinned shoes' `shoes check`, so the schema must flag it too.
  // This keeps the fixture test from passing against a schema that accepts anything.
  // Each names the error that says why, so a schema rejecting it for another
  // reason doesn't pass for the right one.
  type Expected = { instancePath: string; keyword: string; params?: Record<string, unknown> }
  const socks = { address: '0.0.0.0:1080', protocol: { type: 'socks' } }
  const wireguard = { type: 'wireguard', private_key: 'k', addresses: ['10.0.0.1/24'], peers: [] }
  const extra = (instancePath: string, key: string): Expected => ({
    instancePath,
    keyword: 'additionalProperties',
    params: { additionalProperty: key },
  })
  it.each<[string, unknown, Expected]>([
    ['an unknown server key', [{ ...socks, bogus: 1 }], extra('/0', 'bogus')],
    ['a server without protocol', [{ address: '0.0.0.0:1080' }], { instancePath: '/0', keyword: 'required', params: { missingProperty: 'protocol' } }],
    ['an unknown protocol type', [{ address: '0.0.0.0:1080', protocol: { type: 'hysteria3', password: 'x' } }], { instancePath: '/0/protocol/type', keyword: 'enum' }],
    ['an unknown key in a closed protocol', [{ address: '0.0.0.0:1080', protocol: { type: 'ss', cipher: 'aes-128-gcm', password: 'x', extra: 1 } }], extra('/0/protocol', 'extra')],
    ['a rule action other than allow or block', [{ ...socks, rules: [{ masks: '0.0.0.0/0', action: 'drop' }] }], { instancePath: '/0/rules/0/action', keyword: 'enum', params: { allowedValues: ['allow', 'block', null] } }],
    ['the removed rule_set entry', [{ rule_set: 'x', rules: [] }], { instancePath: '/0', keyword: 'not' }],
    ['an entry with no known key', [{ global_limit: { max_connections: 10 } }], extra('/0', 'global_limit')],
    ['rule_cache_dir outside global_settings', [{ rule_cache_dir: '/var/cache/shoes' }], { instancePath: '/0', keyword: 'not' }],
    ['an unknown key in global_settings', [{ global_settings: { bogus: 1 } }], extra('/0/global_settings', 'bogus')],
    ['global_settings and global_limits in one entry', [{ global_settings: {}, global_limits: {} }], { instancePath: '/0', keyword: 'not' }],
    ['an unknown key in ntp', [{ global_settings: { ntp: { server: 'time.example:123', bogus: 1 } } }], extra('/0/global_settings/ntp', 'bogus')],
    ['the removed fallback group type', [{ client_group: 'g', type: 'fallback', client_proxies: ['direct'] }], { instancePath: '/0/type', keyword: 'enum' }],
    ['the removed health_check', [{ client_group: 'g', client_proxies: ['direct'], health_check: { url: 'https://a.example/', interval_secs: 30 } }], extra('/0', 'health_check')],
    ['client_chains and client_proxies in one group', [{ client_group: 'g', client_chains: ['direct'], client_proxies: ['direct'] }], { instancePath: '/0', keyword: 'not' }],
    ['an unknown key in a {chain} member', [{ client_group: 'g', client_chains: [{ chain: ['direct'], bogus: 1 }] }], extra('/0/client_chains/0', 'bogus')],
    ['a bare string in a rule_group', [{ rule_group: 'g', rules: ['a.srs'] }], { instancePath: '/0/rules/0', keyword: 'type', params: { type: 'object' } }],
    ['the renamed {rule_group} predicate', [{ ...socks, rules: [{ masks: { rule_group: 'x' } }] }], extra('/0/rules/0/masks', 'rule_group')],
    ['conditions and masks in one rule', [{ ...socks, rules: [{ masks: '0.0.0.0/0', conditions: { any_destination: true } }] }], { instancePath: '/0/rules/0', keyword: 'not' }],
    ['a source key in a rule without a source', [{ ...socks, rules: [{ masks: '0.0.0.0/0', format: 'srs' }] }], { instancePath: '/0/rules/0', keyword: 'not' }],
    ['a network other than tcp or udp', [{ ...socks, rules: [{ conditions: { network: 'quic' } }] }], { instancePath: '/0/rules/0/conditions/network', keyword: 'enum' }],
    ['an unknown key in a hysteria2 client', [{ client_group: 'g', client_chains: [{ address: 'h.example:443', protocol: { type: 'hysteria2', password: 'p', bogus: 1 } }] }], extra('/0/client_chains/0/protocol', 'bogus')],
    ['hosts: null on a DNS group', [{ dns_group: 'd', hosts: null, dns_servers: 'system' }], { instancePath: '/0/hosts', keyword: 'type' }],
    ['an unknown key in amnezia', [{ address: '0.0.0.0:51820', protocol: { ...wireguard, amnezia: { bogus: 1 } } }], extra('/0/protocol/amnezia', 'bogus')],
    ['phobos on a server', [{ address: '0.0.0.0:51820', protocol: { ...wireguard, phobos: { key: 'k' } } }], extra('/0/protocol', 'phobos')],
    ['a pem with both path and data', [{ pem: 'p', path: 'a.pem', data: 'x' }], { instancePath: '/0', keyword: 'oneOf', params: { passingSchemas: [0, 1] } }],
    ['an unknown key in a DNS server', [{ dns_group: 'd', dns_servers: [{ url: 'udp://1.1.1.1', bogus: 1 }] }], extra('/0/dns_servers/0', 'bogus')],
    ['an unknown key in a certificate source', [{ certificate_source: 'c', type: 'files', cert: '/a.crt', key: '/a.key', bogus: 1 }], extra('/0', 'bogus')],
    ['path_permissions: null', [{ path: '/run/s.sock', protocol: { type: 'socks' }, path_permissions: null }], { instancePath: '/0/path_permissions', keyword: 'type' }],
    ['an unknown key in path_permissions', [{ path: '/run/s.sock', protocol: { type: 'socks' }, path_permissions: { owner: 'shoes' } }], extra('/0/path_permissions', 'owner')],
    ['a mode that isn\'t octal', [{ path: '/run/s.sock', protocol: { type: 'socks' }, path_permissions: { mode: '0800' } }], { instancePath: '/0/path_permissions/mode', keyword: 'anyOf' }],
    ['user: null in path_permissions', [{ path: '/run/s.sock', protocol: { type: 'socks' }, path_permissions: { user: null } }], { instancePath: '/0/path_permissions/user', keyword: 'anyOf' }],
    ['a string where a predicate needs a list', [{ ...socks, rules: [{ masks: { domain: 'example.com' } }] }], { instancePath: '/0/rules/0/masks/domain', keyword: 'type', params: { type: 'array' } }],
  ])('rejects %s', (_label, config, expected) => {
    expect(validate(config)).toBe(false)
    expect(validate.errors).toContainEqual(expect.objectContaining({ ...expected, params: expect.objectContaining(expected.params ?? {}) }))
  })

  // shoes ignores unknown keys in protocols without deny_unknown_fields.
  it('accepts an unknown key where shoes ignores it', () => {
    validate([{ address: '0.0.0.0:1080', protocol: { type: 'socks', bogus: 1 } }])
    expect(validate.errors ?? null).toBeNull()
  })

  // serde reads `key: null` as None for every Option<_> field, so shoes accepts
  // these and the schema must not flag them.
  const socksWith = (extraKeys: Record<string, unknown>) => [{ address: '0.0.0.0:1080', protocol: { type: 'socks' }, ...extraKeys }]
  it.each<[string, unknown]>([
    ['fake_ip: null in a server dns', socksWith({ dns: { fake_ip: null, servers: 'd' } })],
    ['mtu and amnezia: null on WireGuard', [{ address: '0.0.0.0:51820', protocol: { ...wireguard, mtu: null, amnezia: null } }]],
    ['dns: null on a server', socksWith({ dns: null })],
    ['tcp_settings and quic_settings: null on a server', socksWith({ tcp_settings: null, quic_settings: null })],
    ['fake_ip: null in a dns_group', [{ dns_group: 'd', fake_ip: null, dns_servers: 'system' }]],
    ['optional DNS server fields as null', [{ dns_group: 'd', dns_servers: [{ url: 'udp://1.1.1.1', server_name: null, bootstrap_url: null }] }]],
    ['username and password: null on a socks protocol', socksWith({ protocol: { type: 'socks', username: null, password: null } })],
    ['optional TUN fields as null', [{ device_name: 'tun0', name: null, address: null, netmask: null, destination: null, dns: null, device_fd: null }]],
    ['optional client fields as null', [{ client_group: 'g', client_proxies: [{ name: null, tcp_settings: null, quic_settings: null, protocol: { type: 'direct' } }] }]],
    ['url-test group options as null', [{ client_group: 'g', client_proxies: ['direct'], default: null, url: null, interval: null, lazy: null }]],
    ['optional vless server fields as null', socksWith({ protocol: { type: 'vless', user_id: 'u', encryption_limits: null, fallback: null } })],
    ['global_settings: null', [{ global_settings: null }]],
    ['global_settings keys as null', [{ global_settings: { rule_cache_dir: null, default_dns: null, ntp: null, max_connections: null } }]],
    ['a {chain} member name as null', [{ client_group: 'g', client_chains: [{ name: null, chain: ['direct'] }] }]],
    ['optional hysteria2 fields as null', [{ client_group: 'g', client_chains: [{ address: 'h.example:443', protocol: { type: 'hysteria2', password: 'p', obfs: null, hopping: { ports: '443', interval_secs: null } } }] }]],
    ['optional rule-set source fields as null', [{ rule_group: 'g', rules: [{ path: 'a.srs', format: null, behavior: null, code: null, url: null, action: null }] }]],
    ['path_permissions with a name, an ID and a quoted mode', [{ path: '/run/s.sock', protocol: { type: 'socks' }, path_permissions: { user: 'shoes', group: 1000, mode: '0660' } }]],
    // shoes reads a plain 0660 as a string; YAML 1.2, as the editor's linter parses it, as 660.
    ['a plain 0660 mode, read as a number', [{ path: '/run/s.sock', protocol: { type: 'socks' }, path_permissions: { user: '1000', mode: 660 } }]],
    ['path_permissions: {}', [{ path: '/run/s.sock', protocol: { type: 'socks' }, path_permissions: {} }]],
  ])('accepts %s', (_label, config) => {
    validate(config)
    expect(validate.errors ?? null).toBeNull()
  })

  // Fields shoes parses with a custom deserializer that rejects null stay strict.
  it.each<[string, unknown, string]>([
    ['transport: null on a server', socksWith({ transport: null }), '/0/transport'],
    ['native_cache_secs: null on a DNS server', [{ dns_group: 'd', dns_servers: [{ url: 'system', native_cache_secs: null }] }], '/0/dns_servers/0/native_cache_secs'],
    ['cache_file_path: null', [{ cache_file_path: null }], '/0/cache_file_path'],
    ['name: null on a server', socksWith({ name: null }), '/0/name'],
    ['client_chains: null on a group', [{ client_group: 'g', client_chains: null }], '/0/client_chains'],
  ])('still rejects %s', (_label, config, path) => {
    expect(validate(config)).toBe(false)
    expect(validate.errors).toContainEqual(expect.objectContaining({ instancePath: path }))
  })

  it('is what tools/gen-shoes-schema.mjs generates', () => {
    // Regenerate with `node tools/gen-shoes-schema.mjs` after changing the generator.
    const dir = mkdtempSync(join(tmpdir(), 'shoes-schema-'))
    try {
      const out = join(dir, 'schema.json')
      execFileSync(process.execPath, [join(root, 'tools/gen-shoes-schema.mjs'), out])
      expect(readFileSync(out, 'utf8')).toBe(readFileSync(schemaFile, 'utf8'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
