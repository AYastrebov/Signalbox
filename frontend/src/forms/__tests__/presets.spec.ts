import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import shoes from '../../../../schema/shoes-config.panel-0.3.8-6.json'
import { sortKeys, type Schema } from '../../lib/schema-walk'
import { amneziaVersion } from '../amnezia'
import { splitGuard } from '../guard'
import { FIRST_FREE_PORT, freeName, freePort, PRESETS, presetById } from '../presets'
import type { Generators, PresetContext } from '../registry'
import { fieldRules } from '../rules'
import { validateEntry } from '../validate'

const schema = shoes as unknown as Schema
type Obj = Record<string, any>

// The sidecar's e2e (`presets_pass_shoes_check`) runs `shoes check` on these files.
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../sidecar/tests/fixtures/presets')

/** Deterministic, well-formed values: 32-byte keys, UUIDs, an 8-byte hex short id. */
function fakeGenerators(): Generators & { calls: string[] } {
  let n = 0
  const calls: string[] = []
  const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
  return {
    calls,
    async generate(kind: string, body?: object) {
      calls.push(kind)
      switch (kind) {
        case 'reality-keypair':
          return { private_key: 'SMFZpWMQNbIuNgT2q2sGkGRyt0WuG8DZ2i-AsVJpRWk', public_key: 'p' }
        case 'short-id':
          return { short_id: '0123456789abcdef' }
        case 'uuid':
          return { uuid: uuid() }
        case 'ss2022-password': {
          const cipher = (body as { cipher?: string } | undefined)?.cipher
          if (cipher !== '2022-blake3-aes-256-gcm') throw new Error(`unexpected cipher ${cipher}`)
          return { password: btoa('0123456789abcdef0123456789abcdef') }
        }
        case 'wireguard-keypair':
          return { private_key: btoa('0123456789abcdef0123456789abcdef'), public_key: 'p' }
        case 'amnezia-params':
          // A set the hub's generator could have drawn (sidecar/src/amnezia.rs, version 2.0).
          return { amnezia: { jc: 5, jmin: 60, jmax: 140, s1: 37, s2: 88, s3: 21, s4: 14, h1: '104729-1104729', h2: '600000000-601000000', h3: '1200000000-1201000000', h4: '1900000000-1901000000' } }
        default:
          throw new Error(`unexpected generator ${kind}`)
      }
    },
  } as unknown as Generators & { calls: string[] }
}

const ctx: PresetContext = { usedPorts: [], usedNetworks: [], existingNames: [] }
const build = (id: string, c = ctx) => presetById(id)!.build(fakeGenerators(), c) as Promise<Obj>

/** The object of an entry that needs a TLS identity from the operator, if any. */
function identityHolder(entry: Obj): Obj | null {
  if (entry.quic_settings) return entry.quic_settings
  return entry.protocol?.default_tls_target ?? null
}

describe('PRESETS', () => {
  it('lists the presets in order', () => {
    expect(PRESETS.map((p) => p.id)).toEqual(['vless-reality-vision', 'amneziawg', 'hysteria2', 'tuic', 'trojan-tls', 'ss2022', 'anytls', 'socks5', 'http'])
  })

  for (const preset of PRESETS) {
    it(`${preset.id}: the schema and the field rules accept it, but for the certificate or client it can't invent`, async () => {
      const entry = await build(preset.id)
      expect(validateEntry(entry)).toEqual([])
      const rules = fieldRules(entry)
      if (preset.certificate) {
        // Only the missing identity, flagged where the operator fills it in.
        expect(rules.map((p) => p.messageKey)).toEqual(['forms.problem.identityMissing'])
        const holder = identityHolder(entry)!
        Object.assign(holder, { cert: 'cert.pem', key: 'key.pem' })
        expect(fieldRules(entry)).toEqual([])
        expect(validateEntry(entry)).toEqual([])
      } else if (preset.peers) {
        // shoes refuses a WireGuard server without a client, and a client's key is its own to make.
        expect(rules.map((p) => p.messageKey)).toEqual(['forms.problem.wireguardPeers'])
        entry.protocol.peers.push({ public_key: btoa('fedcba9876543210fedcba9876543210'), allowed_ips: ['10.77.0.2/32'] })
        expect(fieldRules(entry)).toEqual([])
        expect(validateEntry(entry)).toEqual([])
      } else {
        expect(rules).toEqual([])
        expect(identityHolder(entry)).toBeNull()
      }
    })
  }

  it('vless-reality-vision asks the operator to choose their own dest', () => {
    expect(presetById('vless-reality-vision')!.noteKey).toBe('listeners.preset.realityNote')
  })

  it('vless-reality-vision puts vision on the Reality target, with plain VLESS inside', async () => {
    const entry = await build('vless-reality-vision')
    expect(entry.protocol.type).toBe('tls')
    const targets = Object.values(entry.protocol.reality_targets) as Obj[]
    expect(targets).toHaveLength(1)
    expect(targets[0].vision).toBe(true)
    expect(targets[0].private_key).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(targets[0].short_ids).toEqual(['0123456789abcdef'])
    expect(targets[0].protocol).toEqual({ type: 'vless', user_id: expect.stringMatching(/^[0-9a-f-]{36}$/) })
  })

  it('hysteria2 and tuic carry transport quic and quic_settings', async () => {
    for (const id of ['hysteria2', 'tuic']) {
      const entry = await build(id)
      expect(entry.transport).toBe('quic')
      expect(entry.quic_settings).toEqual({ alpn_protocols: ['h3'] })
    }
  })

  it('amneziawg has its own key and values, on a free tunnel, with private networks out of reach', async () => {
    const gen = fakeGenerators()
    const entry = (await presetById('amneziawg')!.build(gen, { ...ctx, usedNetworks: ['10.77.0.0/23'] })) as Obj
    expect(gen.calls.sort()).toEqual(['amnezia-params', 'wireguard-keypair'])
    expect(entry.protocol).toMatchObject({ type: 'wireguard', addresses: ['10.77.2.1/24'], mtu: 1280, peers: [] })
    expect(amneziaVersion(entry.protocol.amnezia)).toBe('2.0')
    expect(splitGuard(entry.rules)).toEqual({ guard: 'private', rest: ['allow-all-direct'] })
  })

  it('asks the generators for its keys and IDs', async () => {
    const gen = fakeGenerators()
    await presetById('vless-reality-vision')!.build(gen, ctx)
    expect(gen.calls.sort()).toEqual(['reality-keypair', 'short-id', 'uuid'])
    const ss = fakeGenerators()
    const entry = (await presetById('ss2022')!.build(ss, ctx)) as Obj
    expect(ss.calls).toEqual(['ss2022-password'])
    expect(entry.protocol.cipher).toBe('2022-blake3-aes-256-gcm')
  })

  it('takes the first free port from 20000 up and a name no other entry uses', async () => {
    expect(FIRST_FREE_PORT).toBe(20000)
    expect(freePort([20000, 20001, 20003])).toBe(20002)
    // A range counts as a whole, however wide.
    expect(freePort([[10000, 30000]])).toBe(30001)
    expect(freePort([[20005, 20010], 20000, [19990, 20003]])).toBe(20004)
    expect(freeName('http', ['http', 'http-2'])).toBe('http-3')
    const entry = await build('http', { ...ctx, usedPorts: [20000, 20001], existingNames: ['http'] })
    expect(entry.address).toBe('0.0.0.0:20002')
    expect(entry.name).toBe('http-2')
  })

  it('writes the fixtures the sidecar checks with shoes', async () => {
    if (!existsSync(FIXTURES)) mkdirSync(FIXTURES, { recursive: true })
    const stale: string[] = []
    for (const preset of PRESETS) {
      const entry = sortKeys(await build(preset.id), { $ref: '#/$defs/serverEntry' }, schema)
      const text = `${JSON.stringify(entry, null, 2)}\n`
      const file = join(FIXTURES, `${preset.id}.json`)
      const current = existsSync(file) ? readFileSync(file, 'utf8') : null
      if (current === text) continue
      if (process.env.UPDATE_PRESET_FIXTURES) writeFileSync(file, text)
      else stale.push(preset.id)
    }
    // Run `UPDATE_PRESET_FIXTURES=1 npx vitest run src/forms/__tests__/presets.spec.ts` after changing a preset.
    expect(stale).toEqual([])
  })
})
