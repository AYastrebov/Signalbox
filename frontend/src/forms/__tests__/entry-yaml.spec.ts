import { describe, expect, it } from 'vitest'
import { entryToYaml, mergeOther, splitKnown } from '../entry-yaml'

describe('splitKnown', () => {
  it('separates the keys the form renders from the rest, keeping order', () => {
    const { known, other } = splitKnown({ name: 'a', zzz: 1, address: 'x', yyy: { n: 2 } }, new Set(['name', 'address']))
    expect(known).toEqual({ name: 'a', address: 'x' })
    expect(Object.keys(other)).toEqual(['zzz', 'yyy'])
  })
})

describe('mergeOther', () => {
  it('adds the YAML keys to the form values', () => {
    expect(mergeOther({ name: 'a' }, 'sniff: true\nrules: [allow-all-direct]')).toEqual({
      entry: { name: 'a', sniff: true, rules: ['allow-all-direct'] },
    })
  })
  it('treats empty text and comments as no extra keys', () => {
    expect(mergeOther({ name: 'a' }, '')).toEqual({ entry: { name: 'a' } })
    expect(mergeOther({ name: 'a' }, '# nothing\n')).toEqual({ entry: { name: 'a' } })
  })
  it('returns an error for bad YAML', () => {
    expect(mergeOther({ name: 'a' }, 'a: [1, 2')).toHaveProperty('error')
  })
  it('returns an error for a non-mapping', () => {
    expect(mergeOther({}, '- a\n- b')).toHaveProperty('error')
    expect(mergeOther({}, 'just text')).toHaveProperty('error')
  })
  it('prefers the form value for a key both have', () => {
    expect(mergeOther({ name: 'form' }, 'name: yaml\nsniff: true')).toEqual({ entry: { name: 'form', sniff: true }, ignored: ['name'] })
  })
  it('keeps keys named like Object.prototype members', () => {
    const out = mergeOther({ name: 'a' }, 'constructor: 1\ntoString: x')
    expect(out).toEqual({ entry: { name: 'a', constructor: 1, toString: 'x' } })
  })
})

describe('entryToYaml', () => {
  it('renders block YAML that parses back to the entry, quoting ambiguous strings', () => {
    const entry = { name: 'yes', address: '0.0.0.0:443', protocol: { type: 'vless', user_id: '0123' } }
    const text = entryToYaml(entry)
    expect(text).toContain('name: "yes"')
    expect(text).toContain('\n  type: vless')
    expect(mergeOther({}, text)).toEqual({ entry })
  })
})

describe('entryToYaml quoting', () => {
  const ambiguous = ['yes', '0123', '1:2', '#x', '', ' lead', '~', 'null', '@x', '`x', '1e3', '0x1F', '1_000', 'inf', 'nan', '0o7', '-inf', 'Infinity']
  it.each(ambiguous)('keeps %j a string through a round trip, quoted', (value) => {
    const text = entryToYaml({ v: value })
    expect(text).toMatch(/^v: ["']/)
    expect(mergeOther({}, text)).toEqual({ entry: { v: value } })
  })
  it('leaves an integer and a plain word unquoted', () => {
    expect(entryToYaml({ port: 443, name: 'edge' })).toBe('port: 443\nname: edge\n')
  })
})
