import { describe, expect, it } from 'vitest'
import type { EntryRow } from '../../types/hub'
import { mockCertificates, mockCertificateSummary, mockOutOfDate } from '../certificates'

const NOW = 1_800_000_000
const row = (kind: string, index: number, entry: Record<string, unknown>, enabled?: boolean) => ({ source: 'custom', index, kind, name: entry.name, enabled, entry }) as unknown as EntryRow
const source = (name: string, i: number, over = {}) => row('certificate_source', i, { certificate_source: name, type: 'files', cert: `/${name}.pem`, key: '/k.key', ...over })
const tls = (name: string, i: number, target: object) => row('server', i, { name, protocol: { type: 'tls', tls_targets: { a: { ...target, protocol: { type: 'socks' } } } } })

describe("the mock hub's certificates", () => {
  it('has one in each state, by the word in its name', () => {
    const words = ['web', 'soon', 'expired', 'not-yet', 'waiting', 'missing', 'unreadable', 'invalid']
    const list = mockCertificates(words.map((w, i) => source(w, i)), NOW)
    expect(list.map((c) => c.state)).toEqual(['ok', 'soon', 'expired', 'not_yet', 'waiting', 'missing', 'unreadable', 'invalid'])
    expect(mockCertificateSummary(list)).toMatchObject({ expired: 1, soon: 1, worst: { state: 'expired' } })
  })

  it('finds what listeners name, once each, and leaves out what is off', () => {
    const path = { cert: '/etc/a.pem', key: '/etc/a.key' }
    const list = mockCertificates(
      [source('web', 0), source('off', 1, {}), tls('one', 2, path), tls('two', 3, path), tls('three', 4, { certificate_source: 'web' }), row('server', 5, { name: 'off', protocol: path }, false)].filter((r) => r.entry?.certificate_source !== 'off'),
      NOW,
    )
    expect(list.map((c) => [c.kind, c.path, c.listeners.map((l) => l.name)])).toEqual([
      ['files', '/web.pem', ['three']],
      ['path', '/etc/a.pem', ['one', 'two']],
    ])
  })

  it('fails the renewals of ACME that is late', () => {
    const [late] = mockCertificates([source('soon', 0, { type: 'acme', domains: ['a.example'] })], NOW)
    expect(late).toMatchObject({ kind: 'acme', names: ['a.example'], retry_at: NOW + 3600 })
    expect(late.failure?.reason).toContain('rateLimited')
  })

  it('warns of an expired one only where it changes', () => {
    const before = [source('expired', 0), tls('one', 1, { certificate_source: 'expired' })]
    const added = [...before, tls('two', 2, { certificate_source: 'expired' })]
    expect(mockOutOfDate([], [source('expired', 0)])).toHaveLength(1)
    expect(mockOutOfDate(before, added)).toHaveLength(1)
    expect(mockOutOfDate(before, [...before, tls('plain', 2, {})])).toEqual([])
    expect(mockOutOfDate([], [source('web', 0)])).toEqual([])
  })
})
