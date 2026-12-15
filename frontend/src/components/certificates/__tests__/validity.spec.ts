import { describe, expect, it } from 'vitest'
import type { Certificate } from '../../../types/hub'
import { daysUntil, validity, validityShort } from '../validity'

const NOW = Date.UTC(2026, 11, 15, 12)
const at = (days: number) => NOW / 1000 + days * 86_400

const certificate = (over: Partial<Certificate> = {}): Certificate => ({
  kind: 'files',
  state: 'ok',
  entry: null,
  path: '/etc/shoes/a.pem',
  names: ['a.example'],
  issuer: "Let's Encrypt R11",
  self_signed: false,
  not_before: at(-10),
  not_after: at(80.5),
  renews_at: null,
  failure: null,
  retry_at: null,
  blocks: true,
  listeners: [],
  ...over,
})

describe('validity', () => {
  it('counts whole days', () => {
    expect([13.9, 1, 0.5, -2].map((d) => daysUntil(at(d), NOW))).toEqual([13, 1, 0, 0])
  })

  it.each([
    ['ok', at(80.5), 'Valid until Mar', 'ok'],
    ['soon', at(6.5), 'in 6 days', 'warning'],
    ['soon', at(1.5), 'in 1 day', 'warning'],
    ['soon', at(0.5), 'in less than a day', 'warning'],
    ['expired', at(-3), 'Expired on Dec', 'danger'],
    ['missing', null, "isn't there", 'danger'],
    ['unreadable', null, "can't open", 'danger'],
    ['invalid', null, 'no certificate', 'danger'],
    ['waiting', null, 'No certificate issued yet', 'warning'],
  ] as const)('%s', (state, not_after, text, tone) => {
    const v = validity(certificate({ state, not_after }), NOW)
    expect(v.text).toContain(text)
    expect(v.tone).toBe(tone)
  })

  it('says from when one that is not valid yet will be', () => {
    expect(validity(certificate({ state: 'not_yet', not_before: at(17) }), NOW).text).toContain('Jan 1, 2027')
  })

  it('names a few of many names, and who issued it', () => {
    const names = ['a', 'b', 'c', 'd', 'e'].map((n) => `${n}.example`)
    expect(validity(certificate({ names }), NOW).about).toBe("a.example, b.example, c.example and 2 more · issued by Let's Encrypt R11")
    expect(validity(certificate({ self_signed: true }), NOW).about).toBe('a.example · self-signed')
    // An ACME row has its domains already.
    expect(validity(certificate({ kind: 'acme' }), NOW).about).toBe("issued by Let's Encrypt R11")
  })

  it('tells when ACME renews, or why it could not and when it tries again', () => {
    const acme = certificate({ kind: 'acme', renews_at: at(50), retry_at: at(0.1) })
    // Waiting out a hint of the CA's with a good certificate is nobody's concern.
    expect(validity(acme, NOW).next).toContain('renews it by')
    const failed = validity({ ...acme, failure: { at: at(-0.1), reason: 'no DNS' } }, NOW)
    expect(failed.failure?.reason).toBe('no DNS')
    expect(failed.failure?.text).toContain('attempt failed')
    expect(failed.next).toContain('tries again at')
    expect(validity(certificate({ failure: { at: at(0), reason: 'mismatched' } }), NOW).failure?.text).toContain("couldn't take the files")
    expect(validity({ ...acme, renews_at: at(-1), retry_at: null }, NOW).next, 'a promise already broken').toBe('')
  })

  it('is short in a list', () => {
    expect(validityShort(certificate())).toContain('until Mar')
    expect(validityShort(certificate({ state: 'missing', not_after: null }))).toBe('file missing')
  })
})
