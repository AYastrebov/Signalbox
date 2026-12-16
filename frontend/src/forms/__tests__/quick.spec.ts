// The short form's reading and writing of an entry (specs/35-simpler-flows.md, "The short form").
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PRESETS } from '../presets'
import { besides, defaultTlsTarget, quickFits, quickFor, realitySite, singleAddress, withPort, withRealitySite } from '../quick'

type Obj = Record<string, any>

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../sidecar/tests/fixtures/presets')
const fixture = (id: string): Obj => JSON.parse(readFileSync(join(FIXTURES, `${id}.json`), 'utf8'))

describe('the port', () => {
  it('is read from one host:port, IPv6 included, and may be half typed', () => {
    expect(singleAddress({ address: '0.0.0.0:443' })).toEqual({ host: '0.0.0.0', port: '443' })
    expect(singleAddress({ address: '[::]:8443' })).toEqual({ host: '[::]', port: '8443' })
    expect(singleAddress({ address: '0.0.0.0:' })).toEqual({ host: '0.0.0.0', port: '' })
  })

  it('is not read from a list, a range, a Unix socket or the alias', () => {
    expect(singleAddress({ address: ['0.0.0.0:443'] })).toBeNull()
    expect(singleAddress({ address: '0.0.0.0:20000-20010' })).toBeNull()
    expect(singleAddress({ address: '0.0.0.0:443', path: '/run/shoes.sock' })).toBeNull()
    expect(singleAddress({ addresses: ['0.0.0.0:443'] })).toBeNull()
  })

  it('changes on the same host, and leaves the other keys where they were', () => {
    const next = withPort({ name: 'a', address: '[::]:443', protocol: { type: 'socks' } }, '8443')
    expect(next).toEqual({ name: 'a', address: '[::]:8443', protocol: { type: 'socks' } })
    expect(Object.keys(next)).toEqual(['name', 'address', 'protocol'])
    expect(withPort({ address: ['0.0.0.0:443'] }, '1')).toEqual({ address: ['0.0.0.0:443'] })
  })
})

describe('the site a Reality listener imitates', () => {
  const entry = fixture('vless-reality-vision')

  it("is the one target's server name", () => {
    expect(realitySite(entry)).toBe('www.google.com')
    expect(realitySite(fixture('trojan-tls'))).toBeNull()
    const two = structuredClone(entry)
    two.protocol.reality_targets['www.example.com'] = two.protocol.reality_targets['www.google.com']
    expect(realitySite(two)).toBeNull()
  })

  it('renames the target and moves its dest with it, keeping everything else', () => {
    const next = withRealitySite(entry, 'www.example.org') as Obj
    const was = entry.protocol.reality_targets['www.google.com']
    expect(Object.keys(next.protocol.reality_targets)).toEqual(['www.example.org'])
    expect(next.protocol.reality_targets['www.example.org']).toEqual({ ...was, dest: 'www.example.org:443' })
    expect(Object.keys(next.protocol.reality_targets['www.example.org'])).toEqual(Object.keys(was))
    expect(Object.keys(next)).toEqual(Object.keys(entry))
    // The entry it came from isn't touched.
    expect(realitySite(entry)).toBe('www.google.com')
  })

  it("leaves a dest the operator set apart from the name", () => {
    const apart = structuredClone(entry)
    apart.protocol.reality_targets['www.google.com'].dest = '203.0.113.7:8443'
    const next = withRealitySite(apart, 'www.example.org') as Obj
    expect(next.protocol.reality_targets['www.example.org'].dest).toBe('203.0.113.7:8443')
  })

  it('can be emptied while typing and filled again', () => {
    const empty = withRealitySite(entry, '')
    expect(realitySite(empty)).toBe('')
    const again = withRealitySite(empty, 'www.example.org') as Obj
    expect(again.protocol.reality_targets['www.example.org'].dest).toBe('www.example.org:443')
  })
})

describe('every preset', () => {
  it.each(PRESETS.map((p) => [p.id, p] as const))('%s builds an entry its short form fits', (id, preset) => {
    const entry = fixture(id)
    expect(quickFits(entry, preset.quick)).toBe(true)
    if (preset.quick.includes('tls-identity')) expect(defaultTlsTarget(entry)).not.toBeNull()
    // What needs a certificate asks for one, and nothing else does.
    expect(preset.quick.some((f) => f === 'quic-identity' || f === 'tls-identity')).toBe(!!preset.certificate)
    expect(preset.quick.includes('wireguard-peers')).toBe(!!preset.peers)
  })

  it('stops fitting once the full form gave it another shape', () => {
    const reality = PRESETS.find((p) => p.id === 'vless-reality-vision')!
    const entry = fixture('vless-reality-vision')
    expect(quickFits({ ...entry, address: '0.0.0.0:20000-20010' }, reality.quick)).toBe(false)
    expect(quickFits({ ...entry, protocol: { type: 'socks' } }, reality.quick)).toBe(false)
    const hy2 = PRESETS.find((p) => p.id === 'hysteria2')!
    const { quic_settings: _gone, ...bare } = fixture('hysteria2')
    expect(quickFits(bare, hy2.quick)).toBe(false)
    expect(quickFits({ ...fixture('amneziawg'), protocol: { type: 'socks' } }, PRESETS.find((p) => p.id === 'amneziawg')!.quick)).toBe(false)
  })

  it('recommends four, each with a hint', () => {
    const recommended = PRESETS.filter((p) => p.recommended)
    expect(recommended.map((p) => p.id)).toEqual(['vless-reality-vision', 'amneziawg', 'hysteria2', 'ss2022'])
    expect(recommended.every((p) => p.hintKey)).toBe(true)
  })
})

describe("a listener that's already there", () => {
  const reality = () => fixture('vless-reality-vision')

  it('is asked for its site or its certificate, and its routing', () => {
    expect(quickFor(reality())).toEqual(['reality-site', 'routing'])
    expect(quickFor(fixture('hysteria2'))).toEqual(['quic-identity', 'routing'])
    expect(quickFor(fixture('trojan-tls'))).toEqual(['tls-identity', 'routing'])
    expect(quickFor(fixture('socks5'))).toEqual(['routing'])
    // Its clients have a dialog of their own.
    expect(quickFor(fixture('amneziawg'))).toEqual(['routing'])
    for (const p of PRESETS) expect(quickFits(fixture(p.id), quickFor(fixture(p.id))!)).toBe(true)
  })

  it('is asked only what it has one of', () => {
    const two = reality()
    two.protocol.reality_targets['b.example'] = { ...two.protocol.reality_targets['www.google.com'] }
    expect(quickFor(two)).toEqual(['routing'])
    const both = reality()
    both.protocol.tls_targets = { 'b.example': { protocol: { type: 'socks' } } }
    expect(quickFor(both)).toEqual(['routing'])
    expect(quickFor({ address: ['0.0.0.0:1', '0.0.0.0:2'], protocol: { type: 'socks' } })).toBeNull()
    expect(quickFor({ address: '0.0.0.0:1-9', protocol: { type: 'socks' } })).toBeNull()
  })

  it('names what it sets besides, by where it is and never the value', () => {
    const keys = (entry: Obj) => besides(entry, quickFor(entry)!).map((p) => p[p.length - 1])
    expect(keys(reality())).toEqual(['private_key', 'short_ids', 'vision', 'user_id'])
    expect(keys({ ...fixture('hysteria2'), quic_settings: { cert: 'a', key: 'b', alpn_protocols: ['h3'] }, dns: 'home', rules: 'x' }).sort()).toEqual(['alpn_protocols', 'dns', 'password'])
    expect(keys({ name: 'a', address: '0.0.0.0:1', transport: 'udp', protocol: { type: 'direct' } })).toEqual(['transport'])
    // Two sites: the short form shows neither, so both are named.
    const two = reality()
    two.protocol.reality_targets['b.example'] = { dest: 'b.example:443' }
    expect(besides(two, quickFor(two)!)).toContainEqual(['protocol', 'reality_targets', 'b.example', 'dest'])
  })
})
