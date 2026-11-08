/// <reference types="node" />
// The forms' entry validator is compiled ahead of time (tools/gen-entry-validator.mjs),
// because the hub's CSP refuses ajv's runtime compiler (see csp.spec.ts). These tests
// keep the committed module in step with the schema and with what ajv would compile.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import Ajv2020, { type ErrorObject } from 'ajv/dist/2020'
import { parse } from 'yaml'
import {
  validateCacheFileEntry,
  validateCertificateSourceEntry,
  validateClientGroupEntry,
  validateDnsGroupEntry,
  validateGlobalSettingsEntry,
  validatePemEntry,
  validateRuleGroupEntry,
  validateRuleSourceGroupEntry,
  validateServerEntry,
  validateTunEntry,
} from '../entry-validator.generated'
import * as generatedModule from '../entry-validator.generated'
import { ENTRY_DEFS } from '../entry-kinds'

const root = join(import.meta.dirname, '../../../..')
const generated = join(root, 'frontend/src/forms/entry-validator.generated.js')
const pinnedVersion = readFileSync(join(root, 'deploy/shoes-pins.env'), 'utf8').match(/^SHOES_VERSION=v?(\S+)$/m)?.[1] ?? ''
const schema = JSON.parse(readFileSync(join(root, `schema/shoes-config.v${pinnedVersion}.json`), 'utf8')) as object

const shape = (errors: ErrorObject[] | null | undefined) =>
  (errors ?? []).map((e) => JSON.stringify([e.instancePath, e.keyword, e.params])).sort()

describe('entry-validator.generated.js', () => {
  it('is what tools/gen-entry-validator.mjs generates from the pinned schema', () => {
    // Out of date? Run `npm run gen:validator` in frontend/ (after any schema change).
    const dir = mkdtempSync(join(tmpdir(), 'entry-validator-'))
    try {
      const out = join(dir, 'validator.js')
      execFileSync(process.execPath, [join(root, 'tools/gen-entry-validator.mjs'), out])
      expect(readFileSync(out, 'utf8') === readFileSync(generated, 'utf8'), 'the generated validator is stale: run `npm run gen:validator` in frontend/').toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exports a validator for every form kind', () => {
    for (const def of Object.values(ENTRY_DEFS)) {
      const name = `validate${def[0].toUpperCase()}${def.slice(1)}`
      expect(typeof (generatedModule as Record<string, unknown>)[name], name).toBe('function')
    }
  })

  it('evaluates no strings', () => {
    expect(readFileSync(generated, 'utf8')).not.toMatch(/new Function|\beval\(/)
  })

  // The same verdicts and errors as ajv's runtime compile of the full schema, with the
  // options validate.ts used before (annotations stripped and refs not inlined must not
  // change either). Checked over every entry in shoes' example configs, plus broken copies.
  it('reports what a runtime ajv compile reports', () => {
    const ajv = new Ajv2020({ strict: false, allErrors: true })
    ajv.addSchema(schema, 'shoes')
    const runtime = ajv.getSchema('shoes#/$defs/serverEntry')!
    const fixtureDir = join(root, `schema/fixtures/shoes-v${pinnedVersion}`)
    const entries = readdirSync(fixtureDir)
      .filter((f) => /\.ya?ml$/.test(f))
      .flatMap((f) => parse(readFileSync(join(fixtureDir, f), 'utf8')) as unknown[])
    const broken = entries.flatMap((e) => {
      if (!e || typeof e !== 'object') return []
      const o = e as Record<string, unknown>
      const protocol = (o.protocol && typeof o.protocol === 'object' ? o.protocol : {}) as Record<string, unknown>
      return [
        { ...o, bogus: 1 },
        { ...o, transport: 'carrier-pigeon', address: 5 },
        { ...o, protocol: { ...protocol, type: 'nope' } },
        { ...o, protocol: { ...protocol, bogus: [1] } },
        { ...o, protocol: undefined, rules: 7 },
      ]
    })
    const corpus = [...entries, ...broken, null, 'x', [], {}]
    expect(entries.length).toBeGreaterThan(100)
    let failing = 0
    for (const entry of corpus) {
      const ok = validateServerEntry(entry)
      expect(ok).toBe(runtime(entry))
      expect(shape(validateServerEntry.errors)).toEqual(shape(runtime.errors))
      if (!ok) failing++
    }
    expect(failing).toBeGreaterThan(broken.length / 2)

    // The TUN validator over the same corpus, plus TUN entries good and broken.
    const tunRuntime = ajv.getSchema('shoes#/$defs/tunEntry')!
    const tuns = [
      { device_name: 'tun0', address: '10.0.0.1', netmask: '255.255.255.0' },
      { device_fd: 3, mtu: 1400, rules: 'allow-all-direct' },
      { device_name: 'tun0', bogus: 1 },
      { device_name: 'tun0', mtu: 'big' },
      { address: '10.0.0.1' },
    ]
    for (const entry of [...corpus, ...tuns]) {
      expect(validateTunEntry(entry)).toBe(tunRuntime(entry))
      expect(shape(validateTunEntry.errors)).toEqual(shape(tunRuntime.errors))
    }
  })

  it('validates client groups as a runtime ajv compile does', () => {
    const ajv = new Ajv2020({ strict: false, allErrors: true })
    ajv.addSchema(schema, 'shoes')
    const runtime = ajv.getSchema('shoes#/$defs/clientGroupEntry')!
    const member = { address: 'a:1', protocol: { type: 'socks' } }
    const groups = [
      { client_group: 'nl', client_proxies: [member] },
      { client_group: 'nl', client_proxies: [member, member], type: 'fallback' },
      { client_group: 'nl', client_proxies: [member], type: 'url_test', health_check: { url: 'http://x/', interval_secs: 5 } },
      { client_group: 'nl', client_proxies: [member], bogus: 1 },
      { client_group: 'nl' },
      { client_group: 5, client_proxies: 'x' },
      { client_group: 'nl', type: 'selector', client_chains: [{ chain: [member] }, { name: 'via', chain: ['direct'] }] },
    ]
    expect(validateClientGroupEntry(groups[0])).toBe(true)
    // shoes 0.3.7 removed the fallback type (groups.rs:212-227).
    expect(validateClientGroupEntry(groups[1])).toBe(false)
    expect(validateClientGroupEntry(groups[6])).toBe(true)
    expect(validateClientGroupEntry(groups[3])).toBe(false)
    for (const entry of groups) {
      expect(validateClientGroupEntry(entry)).toBe(runtime(entry))
      expect(shape(validateClientGroupEntry.errors)).toEqual(shape(runtime.errors))
    }
  })

  // Stage 4's kinds: a valid and an invalid sample each (at least), against the runtime compile.
  it.each([
    ['ruleGroupEntry', validateRuleGroupEntry, [
      { rule_group: 'web', rules: [{ masks: '0.0.0.0/0', action: 'allow' }] },
      { rule_group: 'files', rules: [{ path: 'ads.srs', action: 'block' }] },
      { rule_group: 'files', rules: ['geo.srs'] },
      { rule_group: 'web' },
      { rule_group: 'web', rules: [{ masks: 5, action: 'maybe' }] },
    ]],
    ['ruleSourceGroupEntry', validateRuleSourceGroupEntry, [
      { rule_source_group: 'lists', rules: ['geo.srs', { path: 'ads.txt', format: 'mihomo_text', behavior: 'domain' }] },
      { rule_source_group: 'lists', rule: { any: [{ path: 'a.srs' }, { domain: ['x.example'] }] } },
      { rule_source_group: 'lists', rules: [{ masks: '0.0.0.0/0', action: 'block' }] },
      { rule_source_group: 'lists' },
    ]],
    ['dnsGroupEntry', validateDnsGroupEntry, [
      { dns_group: 'd', dns_servers: ['1.1.1.1', 'https://dns.example/dns-query'] },
      { dns_group: 'fake', dns_server: 'system', fake_ip: true },
      { dns_group: 'd' },
      { dns_group: 'd', dns_servers: [], bogus: 1 },
    ]],
    ['certificateSourceEntry', validateCertificateSourceEntry, [
      { certificate_source: 'main', type: 'files', cert: 'a.pem', key: 'b.pem' },
      { certificate_source: 'le', type: 'acme', domains: ['a.example'], accept_terms_of_service: true },
      { certificate_source: 'bad name!', type: 'files', cert: 'a', key: 'b' },
      { certificate_source: 'x', type: 'carrier' },
    ]],
    ['pemEntry', validatePemEntry, [
      { pem: 'ca', path: 'ca.pem' },
      { pem: 'ca', data: '-----BEGIN CERTIFICATE-----' },
      { pem: 'ca' },
      { pem: 'ca', path: 'a', data: 'b' },
    ]],
    ['globalSettingsEntry', validateGlobalSettingsEntry, [
      { global_settings: { max_connections: 100, ntp: { server: 'time.example:123' }, rule_cache_dir: 'rules' } },
      { global_limits: { max_connections: 100, max_connections_per_ip: 10 } },
      { global_limits: null },
      { global_settings: {}, global_limits: {} },
      { global_limits: { max_connections: 0 } },
      { global_limits: { bogus: 1 } },
    ]],
    ['cacheFileEntry', validateCacheFileEntry, [
      { cache_file_path: 'cache.json' },
      { cache_file_path: '' },
      { cache_file_path: 'c', clash_api_address: '127.0.0.1:9090' },
      {},
    ]],
  ] as const)('validates %s as a runtime ajv compile does', (def, validate, samples) => {
    const ajv = new Ajv2020({ strict: false, allErrors: true })
    ajv.addSchema(schema, 'shoes')
    const runtime = ajv.getSchema(`shoes#/$defs/${def}`)!
    expect(validate(samples[0])).toBe(true)
    expect(validate(samples[samples.length - 1])).toBe(false)
    for (const entry of [...samples, null, 'x', []]) {
      expect(validate(entry)).toBe(runtime(entry))
      expect(shape(validate.errors)).toEqual(shape(runtime.errors))
    }
  })
})
