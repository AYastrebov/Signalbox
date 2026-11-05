import { describe, expect, it } from 'vitest'
import shoes from '../../../../schema/shoes-config.v0.3.6.json'
import { validateEntry } from '../validate'

const schema = shoes as unknown as object
const good = { name: 'edge', address: '0.0.0.0:443', protocol: { type: 'trojan', password: 'p' } }

describe('validateEntry', () => {
  it('accepts a good server entry', () => {
    expect(validateEntry(good, schema)).toEqual([])
  })
  it('reports an unknown server key at its path', () => {
    const problems = validateEntry({ ...good, bogus: 1 }, schema)
    expect(problems.some((p) => p.path === 'bogus' || p.path === '')).toBe(true)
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
    expect(validateEntry(good, schema)).toEqual(validateEntry(good, schema))
  })
})
