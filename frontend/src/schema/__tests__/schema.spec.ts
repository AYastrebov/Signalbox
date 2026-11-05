/// <reference types="node" />
// Contract test: the editor's JSON Schema must accept every example config
// shipped with the pinned shoes release. Schema errors are hints in the
// editor; `shoes check` stays authoritative, so the schema must never flag a
// config that shoes accepts.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import Ajv2020 from 'ajv/dist/2020'
import { parse } from 'yaml'

const root = join(import.meta.dirname, '../../../..')

const pins = readFileSync(join(root, 'deploy/shoes-pins.env'), 'utf8')
const pinnedVersion = pins.match(/^SHOES_VERSION=v?(\S+)$/m)?.[1] ?? ''

const schemaFile = join(root, `schema/shoes-config.v${pinnedVersion}.json`)
const schema = JSON.parse(readFileSync(schemaFile, 'utf8')) as Record<string, unknown>

const fixtureDir = join(root, `schema/fixtures/shoes-v${pinnedVersion}`)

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
    // shoes v0.3.6 ships 54 example configs.
    expect(fixtures.length).toBeGreaterThanOrEqual(54)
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

  // Each of these fails `shoes check` at v0.3.6, so the schema must flag it too.
  // This keeps the fixture test from passing against a schema that accepts anything.
  // Each names the error that says why, so a schema rejecting it for another
  // reason doesn't pass for the right one.
  type Expected = { instancePath: string; keyword: string; params?: Record<string, unknown> }
  const socks = { address: '0.0.0.0:1080', protocol: { type: 'socks' } }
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
    ['a rule action other than allow or block', [{ ...socks, rules: [{ masks: '0.0.0.0/0', action: 'drop' }] }], { instancePath: '/0/rules/0/action', keyword: 'enum', params: { allowedValues: ['allow', 'block'] } }],
    ['the removed rule_set entry', [{ rule_set: 'x', rules: [] }], { instancePath: '/0', keyword: 'not' }],
    ['an entry with no known key', [{ global_settings: { max_connections: 10 } }], extra('/0', 'global_settings')],
    ['client_chains on a client_group', [{ client_group: 'g', client_chains: ['direct'] }], extra('/0', 'client_chains')],
    ['a pem with both path and data', [{ pem: 'p', path: 'a.pem', data: 'x' }], { instancePath: '/0', keyword: 'oneOf', params: { passingSchemas: [0, 1] } }],
    ['an unknown key in a DNS server', [{ dns_group: 'd', dns_servers: [{ url: 'udp://1.1.1.1', bogus: 1 }] }], extra('/0/dns_servers/0', 'bogus')],
    ['an unknown key in a certificate source', [{ certificate_source: 'c', type: 'files', cert: '/a.crt', key: '/a.key', bogus: 1 }], extra('/0', 'bogus')],
    ['a string where a predicate needs a list', [{ ...socks, rules: [{ masks: { domain: 'example.com' } }] }], { instancePath: '/0/rules/0/masks/domain', keyword: 'type', params: { type: 'array' } }],
  ])('rejects %s', (_label, config, expected) => {
    expect(validate(config)).toBe(false)
    expect(validate.errors).toContainEqual(expect.objectContaining({ ...expected, params: expect.objectContaining(expected.params ?? {}) }))
  })

  // shoes v0.3.6 ignores unknown keys in protocols without deny_unknown_fields.
  it('accepts an unknown key where shoes ignores it', () => {
    validate([{ address: '0.0.0.0:1080', protocol: { type: 'socks', bogus: 1 } }])
    expect(validate.errors ?? null).toBeNull()
  })
})
