import { describe, expect, it } from 'vitest'
import shoes from '../../../../schema/shoes-config.v0.3.6.json'
import { compiledCount, validateEntry } from '../validate'

const schema = shoes as unknown as object
const good = { name: 'edge', address: '0.0.0.0:443', protocol: { type: 'trojan', password: 'p' } }

describe('validateEntry', () => {
  it('accepts a good server entry', () => {
    expect(validateEntry(good, schema)).toEqual([])
  })
  it('reports an unknown server key at its path', () => {
    const problems = validateEntry({ ...good, bogus: 1 }, schema)
    expect(problems.some((p) => p.path === 'bogus')).toBe(true)
    expect(problems.some((p) => p.messageKey === 'forms.problem.schema.unknownKey' && p.params?.key === 'bogus')).toBe(true)
  })
  it('reports a wrong enum at its path', () => {
    const problems = validateEntry({ ...good, transport: 'carrier-pigeon' }, schema)
    const hit = problems.find((p) => p.path === 'transport')
    expect(hit?.messageKey).toBe('forms.problem.schema.enum')
  })
  it('reports a missing required key under a nested path', () => {
    const problems = validateEntry({ address: 'a:1', protocol: { type: 'tls', reality_targets: { 'x.example.com': { dest: 'a:1', protocol: { type: 'trojan', password: 'p' } } } } }, schema)
    expect(problems.some((p) => p.path === 'protocol.reality_targets.x.example.com.private_key' && p.messageKey === 'forms.problem.required')).toBe(true)
  })
  it('compiles a schema once', () => {
    const own = JSON.parse(JSON.stringify(schema)) as object
    const before = compiledCount()
    validateEntry(good, own)
    validateEntry({ ...good, bogus: 1 }, own)
    expect(compiledCount()).toBe(before + 1)
  })
  it('throws a clear error when the schema has no serverEntry', () => {
    expect(() => validateEntry(good, { $defs: {} })).toThrow(/serverEntry/)
  })

  describe('anyOf noise', () => {
    it('a shape mismatch gives one problem listing the accepted types', () => {
      const rules = validateEntry({ ...good, rules: 7 }, schema).filter((p) => p.path === 'rules')
      expect(rules).toHaveLength(1)
      expect(rules[0].messageKey).toBe('forms.problem.schema.anyOfTypes')
      const address = validateEntry({ ...good, address: 5 }, schema).filter((p) => p.path === 'address')
      expect(address).toHaveLength(1)
      expect(address[0].params?.types).toMatch(/string/)
      expect(address[0].params?.types).toMatch(/array/)
    })
    it('an error deeper than the anyOf wins over the wrapper', () => {
      const problems = validateEntry({ ...good, quic_settings: { num_endpoints: 'x' } }, schema)
      expect(problems.filter((p) => p.path === 'quic_settings')).toEqual([])
      expect(problems.some((p) => p.path === 'quic_settings.num_endpoints' && p.messageKey === 'forms.problem.schema.type')).toBe(true)
    })
    it('a valid value of an anyOf field raises nothing', () => {
      expect(validateEntry({ ...good, address: ['0.0.0.0:1'], quic_settings: null }, schema)).toEqual([])
    })
  })
})
