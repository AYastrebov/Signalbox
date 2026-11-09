import { describe, expect, it } from 'vitest'
import { masksKey, readMasks, writeMasks, type Condition } from '../masks'

type E = Record<string, unknown>
const conditions = (value: unknown): Condition[] => {
  const view = readMasks(value)
  if (!('conditions' in view)) throw new Error('opened as YAML')
  return view.conditions
}
/** Opens the mask, saves it back with nothing changed. */
const resave = (value: unknown) => writeMasks(conditions(value), value)

// Review Focus 1, shape by shape: each short way of writing a mask opens as conditions and an
// unchanged save hands back the very value it read (so the YAML is byte-equal).
describe('readMasks and writeMasks round-trip (rules/config.rs:13-60)', () => {
  it('a single legacy string opens as one Address masks condition and saves back as is', () => {
    expect(conditions('example.com')).toEqual([{ type: 'legacy', values: ['example.com'] }])
    const v = '0.0.0.0/0'
    expect(resave(v)).toBe(v)
  })

  it('a list of legacy strings is one Address masks condition, saved back as the same list', () => {
    const v = ['10.0.0.0/8', 'example.com', '192.0.2.1:443']
    expect(conditions(v)).toEqual([{ type: 'legacy', values: v }])
    expect(resave(v)).toBe(v)
  })

  it('a single predicate not in a list opens as one condition and saves back as is', () => {
    const v = { domain_suffix: ['example.com', 'example.org'] }
    expect(conditions(v)).toEqual([{ type: 'domain_suffix', values: ['example.com', 'example.org'] }])
    expect(resave(v)).toBe(v)
  })

  it('every typed predicate opens as its condition', () => {
    expect(conditions({ ip_cidr: ['10.0.0.0/8'] })).toEqual([{ type: 'ip_cidr', values: ['10.0.0.0/8'] }])
    expect(conditions({ destination_port: [443, 8443] })).toEqual([{ type: 'destination_port', values: [443, 8443] }])
    expect(conditions({ destination_port_range: ['1000:2000'] })).toEqual([{ type: 'destination_port_range', values: ['1000:2000'] }])
    expect(conditions({ rule_source_group: 'ads' })).toEqual([{ type: 'rule_source_group', values: ['ads'] }])
    expect(conditions({ any_destination: true })).toEqual([{ type: 'any_destination', values: [] }])
    const source = { path: 'geosite.dat', format: 'geosite_dat', code: 'cn' }
    expect(conditions(source)).toEqual([{ type: 'path', values: [], source }])
    expect(resave(source)).toBe(source)
  })

  it('a list mixing predicates and legacy strings opens as conditions, runs of strings as one', () => {
    const v = ['a.example', 'b.example', { domain_keyword: ['ads'] }, '10.0.0.0/8']
    expect(conditions(v)).toEqual([
      { type: 'legacy', values: ['a.example', 'b.example'] },
      { type: 'domain_keyword', values: ['ads'] },
      { type: 'legacy', values: ['10.0.0.0/8'] },
    ])
    expect(resave(v)).toBe(v)
  })

  it('the mask alias is read like masks', () => {
    expect(masksKey({ mask: 'example.com', action: 'allow' })).toBe('mask')
    expect(masksKey({ masks: 'example.com' })).toBe('masks')
    expect(masksKey({ action: 'block' })).toBe('masks')
    const rule: E = { mask: ['example.com', 'example.org'] }
    expect(resave(rule[masksKey(rule)])).toBe(rule.mask)
  })

  it("shoes 0.3.7's conditions spelling is read and written back under its own key (types/rules.rs:266-268)", () => {
    expect(masksKey({ conditions: { domain: ['a.example'] }, action: 'allow' })).toBe('conditions')
    expect(masksKey({ masks: 'x', mask: 'y' })).toBe('masks')
  })

  it('a top-level any of plain predicates opens as conditions, saves back unchanged, and a change writes a list', () => {
    // A list is shoes' any already (rules/config.rs:20-27), so the conditions can show it.
    const v = { any: [{ domain: ['a.example'] }, 'b.example'] }
    expect(conditions(v)).toEqual([
      { type: 'domain', values: ['a.example'] },
      { type: 'legacy', values: ['b.example'] },
    ])
    expect(resave(v)).toBe(v)
    const changed = [...conditions(v), { type: 'ip_cidr', values: ['10.0.0.0/8'] }]
    expect(writeMasks(changed, v)).toEqual([{ domain: ['a.example'] }, 'b.example', { ip_cidr: ['10.0.0.0/8'] }])
  })
})

describe('Match as YAML: what the conditions cannot express', () => {
  const yaml = (v: unknown) => expect(readMasks(v)).toEqual({ yaml: true })

  it('all and not open as YAML', () => {
    yaml({ all: [{ domain_suffix: ['example.com'] }, { destination_port: [443] }] })
    yaml({ not: { ip_cidr: ['10.0.0.0/8'] } })
    yaml([{ not: 'example.com' }, 'example.org'])
  })

  it('an any nested inside a list or inside any opens as YAML', () => {
    yaml(['example.com', { any: [{ domain: ['a.example'] }] }])
    yaml({ any: [{ any: ['a.example'] }] })
    yaml({ any: [{ all: ['a.example'] }] })
    yaml([['a.example'], 'b.example'])
  })

  it('shapes shoes refuses stay YAML, so nothing is lost', () => {
    yaml([])
    yaml({ any: [] })
    yaml({ domain: 'example.com' })
    yaml({ domain: ['a'], ip_cidr: ['10.0.0.0/8'] })
    yaml({ unknown: ['a'] })
    // shoes 0.3.7 renamed it {rule_source_group} and refuses the old key (rules/config.rs:121-123).
    yaml({ rule_group: 'ads' })
    // 0.3.7's {masks} leaf and a remote source come with stage B (spec 28 B10, B11).
    yaml({ masks: ['a.example'] })
    // A network or protocol shoes doesn't know is refused (rules/config.rs tests at v0.3.7).
    yaml({ network: 'quic' })
    yaml({ protocol: ['stun', 'typo'] })
    yaml({ network: null })
    yaml({ protocol: false })
    yaml({ url: 'https://example.com/ads.srs', path: 'ads.srs' })
    yaml({ any_destination: false })
    yaml({ destination_port: ['443'] })
    yaml(42)
    yaml(null)
  })
})

describe('the network and protocol conditions (spec 28 B1)', () => {
  it('read one value or a list', () => {
    expect(readMasks({ network: 'udp' })).toEqual({ conditions: [{ type: 'network', values: ['udp'] }] })
    expect(readMasks({ protocol: ['stun', 'dtls'] })).toEqual({ conditions: [{ type: 'protocol', values: ['stun', 'dtls'] }] })
    expect(readMasks([{ network: 'udp' }, { protocol: 'stun' }])).toEqual({
      conditions: [
        { type: 'network', values: ['udp'] },
        { type: 'protocol', values: ['stun'] },
      ],
    })
  })

  it('keep an empty list as a condition, for the rules to flag', () => {
    expect(readMasks({ network: [] })).toEqual({ conditions: [{ type: 'network', values: [] }] })
  })

  it('write one pick as a value and several as a list', () => {
    expect(writeMasks([{ type: 'network', values: ['tcp'] }], undefined)).toEqual({ network: 'tcp' })
    expect(writeMasks([{ type: 'protocol', values: ['stun', 'dtls'] }], undefined)).toEqual({ protocol: ['stun', 'dtls'] })
    expect(writeMasks([{ type: 'network', values: [] }], undefined)).toEqual({ network: [] })
  })

  it('give back the value read on an unchanged save', () => {
    const original = { protocol: ['dtls'] }
    expect(writeMasks([{ type: 'protocol', values: ['dtls'] }], original)).toBe(original)
  })
})

describe('writeMasks with changed conditions', () => {
  it('one condition writes a single predicate', () => {
    expect(writeMasks([{ type: 'domain', values: ['a.example'] }], 'x.example')).toEqual({ domain: ['a.example'] })
    expect(writeMasks([{ type: 'rule_source_group', values: ['ads'] }], undefined)).toEqual({ rule_source_group: 'ads' })
    expect(writeMasks([{ type: 'any_destination', values: [] }], undefined)).toEqual({ any_destination: true })
    const source = { path: 'rules.srs' }
    expect(writeMasks([{ type: 'path', values: [], source }], undefined)).toEqual(source)
  })

  it('legacy strings stay strings: one is a string, several a list of strings', () => {
    expect(writeMasks([{ type: 'legacy', values: ['example.com'] }], undefined)).toBe('example.com')
    expect(writeMasks([{ type: 'legacy', values: ['a.example', 'b.example'] }], undefined)).toEqual(['a.example', 'b.example'])
  })

  it('several conditions write a list, with legacy strings spread into it', () => {
    const out = writeMasks(
      [
        { type: 'legacy', values: ['a.example', 'b.example'] },
        { type: 'destination_port', values: [443] },
      ],
      'a.example',
    )
    expect(out).toEqual(['a.example', 'b.example', { destination_port: [443] }])
    expect(conditions(out)).toEqual([
      { type: 'legacy', values: ['a.example', 'b.example'] },
      { type: 'destination_port', values: [443] },
    ])
  })

  it('a changed value is a fresh value, not the original edited in place', () => {
    const v = { domain: ['a.example'] }
    const out = writeMasks([{ type: 'domain', values: ['b.example'] }], v)
    expect(out).toEqual({ domain: ['b.example'] })
    expect(v).toEqual({ domain: ['a.example'] })
  })

  it('no conditions write no mask, never an empty list ("masks cannot be empty")', () => {
    expect(writeMasks([], 'example.com')).toBeUndefined()
  })
})
