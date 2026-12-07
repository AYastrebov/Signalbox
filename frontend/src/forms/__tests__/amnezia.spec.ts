import { describe, expect, it } from 'vitest'
import { amneziaRules, amneziaVersion, amneziaWarnings, badSignatureTag, isPlain, parseRange, phobosRules } from '../amnezia'

const KEY = btoa('0123456789abcdef0123456789abcdef')
const SET = { jc: 4, jmin: 40, jmax: 80, s1: 20, s2: 130, s3: 12, s4: 12, h1: '100-200', h2: '300-400', h3: '500-600', h4: '700-800' }
const problems = (block: unknown) => amneziaRules(block, 'p').map((p) => `${p.path} ${p.messageKey.replace('forms.problem.amnezia.', '')}`)

describe('parseRange', () => {
  it('reads a number and a range, and nothing else', () => {
    expect(parseRange(5)).toEqual([5, 5])
    expect(parseRange('5')).toEqual([5, 5])
    expect(parseRange('5-10')).toEqual([5, 10])
    expect(parseRange('0-4294967295')).toEqual([0, 4294967295])
    for (const bad of ['10-5', '', '-5', '5-', 'a', '1-2-3', '4294967296', -1, 1.5, null, undefined]) expect(parseRange(bad), String(bad)).toBeNull()
  })
})

describe('badSignatureTag', () => {
  it('names the first tag shoes refuses', () => {
    expect(badSignatureTag('<b 0xc300><r 8><rc 4><rd 4><t>')).toBeNull()
    expect(badSignatureTag('')).toBeNull()
    expect(badSignatureTag('<r 8><x 1>')).toBe('<x 1>')
    expect(badSignatureTag('<b 0xabc>')).toBe('<b 0xabc>')
    expect(badSignatureTag('<r>')).toBe('<r>')
    expect(badSignatureTag('<r 70000>')).toBe('<r 70000>')
    expect(badSignatureTag('<r 8')).toBe('<r 8')
  })
})

describe('amneziaRules', () => {
  it('accepts a generated set, an empty block and no block', () => {
    expect(problems(SET)).toEqual([])
    expect(problems({ ...SET, header_protection_key: KEY })).toEqual([])
    expect(problems({})).toEqual([])
    expect(problems(undefined)).toEqual([])
  })

  it('refuses junk sizes the wrong way round, only while junk is sent', () => {
    expect(problems({ jc: 1, jmin: 90, jmax: 80 })).toEqual(['p.jmax junkSizes'])
    expect(problems({ jmin: 90, jmax: 80 })).toEqual([])
  })

  it('refuses malformed and overlapping headers, on the one that was written', () => {
    expect(problems({ ...SET, h1: '9-5' })).toEqual(['p.h1 range'])
    expect(problems({ ...SET, h2: '150-250' })).toEqual(['p.h2 headersOverlap'])
    // H2 unset is WireGuard's own 2, which H1 covers.
    expect(problems({ h1: '1-2' })).toEqual(['p.h1 headersOverlap'])
  })

  it('wants prefixes of 12 bytes under a header protection key, which all zeros turns off', () => {
    expect(problems({ ...SET, s3: 11, header_protection_key: KEY })).toEqual(['p.s3 prefixTooShort'])
    expect(problems({ ...SET, s3: 11, header_protection_key: '0'.repeat(64) })).toEqual([])
    expect(problems({ ...SET, header_protection_key: 'abc' })).toEqual(['p.header_protection_key headerKey'])
  })

  it('refuses a malformed signature packet and timer', () => {
    expect(problems({ ...SET, i1: '<q>' })).toEqual(['p.i1 signature'])
    expect(problems({ ...SET, rekey_after_time: 'soon' })).toEqual(['p.rekey_after_time range'])
  })
})

describe('phobosRules', () => {
  it('refuses Phobos beside AmneziaWG values, but not beside an empty block', () => {
    expect(phobosRules({ phobos: { key: 'k' }, amnezia: {} }, 'p')).toEqual([])
    expect(phobosRules({ phobos: { key: 'k' }, amnezia: SET }, 'p').map((p) => p.path)).toEqual(['p.phobos'])
  })

  it('bounds the key and the sizes', () => {
    expect(phobosRules({ phobos: { key: 'k'.repeat(256) } }, 'p').map((p) => p.path)).toEqual(['p.phobos.key'])
    expect(phobosRules({ phobos: { key: 'k', max_dummy: 1025, media_pt: 127 } }, 'p').map((p) => p.path)).toEqual(['p.phobos.max_dummy'])
  })
})

describe('what a block amounts to', () => {
  it('knows plain WireGuard and the version', () => {
    expect(isPlain({})).toBe(true)
    expect(isPlain({ jc: 0, h1: 1, h2: '2', i1: 'no tags', random_trailers: false, content_padding_addition: 0 })).toBe(true)
    expect(amneziaVersion({ s1: 0 })).toBeNull()
    expect(amneziaVersion(SET)).toBe('2.0')
    expect(amneziaVersion({ ...SET, header_protection_key: KEY })).toBe('3.0')
    expect(amneziaVersion({ ...SET, random_trailers: true })).toBe('3.1')
  })

  it('warns of a set that connects and does nothing, or runs slowly', () => {
    expect(amneziaWarnings({}, true)).toEqual(['forms.amnezia.warn.plain'])
    expect(amneziaWarnings({}, false)).toEqual(['forms.amnezia.warn.plainClient'])
    expect(amneziaWarnings(SET, true)).toEqual([])
    expect(amneziaWarnings({ ...SET, random_trailers: true }, true)).toEqual(['forms.amnezia.warn.trailersPrefixes'])
    const even = { ...SET, s1: 12, s2: 12, s3: 12, s4: 12, random_trailers: true }
    expect(amneziaWarnings(even, true)).toEqual([])
    expect(amneziaWarnings({ ...even, content_padding_addition: '1-9' }, true)).toEqual(['forms.amnezia.warn.trailersPadding'])
  })
})
