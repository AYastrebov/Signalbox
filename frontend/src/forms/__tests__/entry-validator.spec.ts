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
import { validateClientGroupEntry, validateServerEntry, validateTunEntry } from '../entry-validator.generated'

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
    ]
    expect(validateClientGroupEntry(groups[0])).toBe(true)
    expect(validateClientGroupEntry(groups[1])).toBe(true)
    expect(validateClientGroupEntry(groups[3])).toBe(false)
    for (const entry of groups) {
      expect(validateClientGroupEntry(entry)).toBe(runtime(entry))
      expect(shape(validateClientGroupEntry.errors)).toEqual(shape(runtime.errors))
    }
  })
})
