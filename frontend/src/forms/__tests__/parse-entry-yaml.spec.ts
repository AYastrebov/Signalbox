import { describe, expect, it } from 'vitest'
import { EntryYamlError, entryToYaml, mergeOther, parseEntryYaml } from '../entry-yaml'

describe('parseEntryYaml', () => {
  it('keeps plain digits with a leading zero as strings, as shoes does', () => {
    expect(parseEntryYaml('a: 0123\nb: -0123\nc: +007\nd: 0\ne: 0x1f\nf: 10\ng: "0123"\nh: 0o17\ni: 0.5')).toEqual({
      a: '0123',
      b: '-0123',
      c: '+007',
      d: 0,
      e: 31,
      f: 10,
      g: '0123',
      h: 15,
      i: 0.5,
    })
  })

  it('reads them in lists and nested maps too', () => {
    expect(parseEntryYaml('- 0123\n- x: 00')).toEqual(['0123', { x: '00' }])
  })

  it('throws on bad syntax', () => {
    expect(() => parseEntryYaml('a: [')).toThrow()
  })

  it('round-trips text → value → text', () => {
    const value = parseEntryYaml('password: 0123')
    expect(entryToYaml(value)).toBe('password: "0123"\n')
    expect(parseEntryYaml(entryToYaml(value))).toEqual(value)
  })

  it('is what mergeOther uses', () => {
    expect(mergeOther({}, 'password: 0123')).toEqual({ entry: { password: '0123' } })
  })

  it('ignores keys the form owns even when they are not set', () => {
    expect(mergeOther({}, 'transport: quic\nx: 1', new Set(['transport']))).toEqual({ entry: { x: 1 }, ignored: ['transport'] })
  })
})

// shoes' YAML reader (serde_yaml 0.9.34) on plain scalars, as the sidecar measured it.
const SHOES_SCALARS: [string, unknown][] = [
  ['0123', '0123'], ['00112233', '00112233'], ['00', '00'], ['08', '08'],
  ['0o17', 15], ['0x1F', 31], ['0xff', 255], ['0b11', 3],
  ['+0x1F', 31], ['-0x1F', -31], ['+0o17', 15],
  ['0X1F', '0X1F'], ['0O17', '0O17'], ['0x_1F', '0x_1F'],
  ['+5', 5], ['-5', -5], ['-0', 0],
  ['1_000', '1_000'], ['1:30', '1:30'],
  ['1e3', 1000], ['1E3', 1000], ['+1e+3', 1000],
  ['.5', 0.5], ['5.', 5], ['-.5', -0.5], ['012.5', 12.5],
  ['~', null], ['null', null], ['Null', null], ['NULL', null], ['', null],
  ['nUll', 'nUll'], ['tRue', 'tRue'], ['inf', 'inf'], ['nan', 'nan'],
  ['yes', 'yes'], ['no', 'no'], ['on', 'on'], ['off', 'off'], ['y', 'y'], ['n', 'n'], ['Yes', 'Yes'],
  ['true', true], ['True', true], ['TRUE', true], ['false', false], ['False', false], ['FALSE', false],
  ['"0x1F"', '0x1F'], ["'true'", 'true'], ['"~"', '~'], ['|\n    12', '12\n'], ['>-\n    1e3', '1e3'],
]

describe('parseEntryYaml reads plain scalars as shoes does', () => {
  it.each(SHOES_SCALARS)('v: %s', (source, expected) => {
    expect(parseEntryYaml(`v: ${source}`)).toEqual({ v: expected })
  })

  it.each(['.inf', '-.inf', '+.Inf', '.INF', '.nan', '.NaN', '.NAN'])('refuses %s, which JSON cannot hold', (source) => {
    expect(() => parseEntryYaml(`v: ${source}`)).toThrow(EntryYamlError)
    try {
      parseEntryYaml(`v: ${source}`)
    } catch (e) {
      expect((e as EntryYamlError).messageKey).toBe('forms.problem.yamlNonFinite')
    }
  })

  it('refuses an integer JavaScript cannot hold exactly, and says to quote it', () => {
    expect(parseEntryYaml('v: 9007199254740991')).toEqual({ v: 9007199254740991 })
    for (const big of ['9007199254740993', '0x20000000000001', '-9007199254740993']) {
      try {
        parseEntryYaml(`v: ${big}`)
        expect.unreachable(big)
      } catch (e) {
        expect(e).toBeInstanceOf(EntryYamlError)
        expect((e as EntryYamlError).messageKey).toBe('forms.problem.yamlUnsafeInteger')
        expect((e as EntryYamlError).params).toEqual({ value: big })
      }
    }
    expect(mergeOther({}, 'id: 9007199254740993')).toEqual({ error: 'forms.problem.yamlUnsafeInteger', params: { value: '9007199254740993' } })
  })
})

describe('entryToYaml quotes what shoes would read as another type', () => {
  it.each(['0123', '0b11', '+0x1F', '-0x1F', '+0o17', '5.', '.5', '012.5', '1E3', 'True', 'NULL', '~', 'true', '-0', '.inf', '1e3'])('"%s"', (s) => {
    const text = entryToYaml({ v: s })
    expect(text).toBe(`v: "${s}"\n`)
    expect(parseEntryYaml(text)).toEqual({ v: s })
  })

  it('leaves strings shoes reads as strings plain', () => {
    for (const s of ['0X1F', '1_000', 'nUll', 'inf', 'edge']) expect(parseEntryYaml(entryToYaml({ v: s }))).toEqual({ v: s })
  })
})

describe('parseEntryYaml, round 3', () => {
  const key = (fn: () => unknown) => {
    try {
      fn()
    } catch (e) {
      return e instanceof EntryYamlError ? e.messageKey : 'other error'
    }
    return 'no error'
  }

  it.each(['1e999', '-1e999', '+1.5e400'])('refuses %s, which overflows to infinity', (source) => {
    expect(key(() => parseEntryYaml(`timeout: ${source}`))).toBe('forms.problem.yamlNonFinite')
  })

  it('honours !!str on a plain scalar', () => {
    expect(parseEntryYaml('a: !!str true\nb: !!str 0x1F\nc: !!str\nd: !<tag:yaml.org,2002:str> 5')).toEqual({ a: 'true', b: '0x1F', c: '', d: '5' })
  })

  it.each(['a: !!int 5', 'a: !!bool true', 'a: !!float 1', 'a: !custom x', 'a: !!binary aGk=', 'a: !!seq [1]', 'a: !!map {b: 1}'])('refuses the tag in %s', (text) => {
    expect(key(() => parseEntryYaml(text))).toBe('forms.problem.yamlTag')
  })

  it('refuses a complex key', () => {
    expect(key(() => parseEntryYaml('? [1, 2]\n: a'))).toBe('forms.problem.yamlComplexKey')
    expect(key(() => parseEntryYaml('{a: 1}: b'))).toBe('forms.problem.yamlComplexKey')
  })

  it('keeps a null-looking key as its text', () => {
    expect(parseEntryYaml('null: a\n~: b\nNULL: c\ntrue: d\n1: e')).toEqual({ null: 'a', '~': 'b', NULL: 'c', true: 'd', 1: 'e' })
  })
})
