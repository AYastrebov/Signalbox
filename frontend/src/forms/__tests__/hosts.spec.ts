import { describe, expect, it } from 'vitest'
import { readHosts, unwritable, writeHosts, type HostRow } from '../hosts'

const row = (host: string, ips: string[], list = ips.length !== 1): HostRow => ({ host, ips, list })

describe('readHosts', () => {
  it('reads a map of hostname to one IP or a list', () => {
    expect(readHosts({ 'nas.lan': '192.168.1.10', 'tv.lan': ['192.168.1.20', 'fd00::20'], 'one.lan': ['10.0.0.1'] })).toEqual([
      row('nas.lan', ['192.168.1.10'], false),
      row('tv.lan', ['192.168.1.20', 'fd00::20'], true),
      row('one.lan', ['10.0.0.1'], true),
    ])
    expect(readHosts(undefined)).toEqual([])
    expect(readHosts(null)).toEqual([])
  })

  it('leaves anything else to YAML', () => {
    expect(readHosts(['nas.lan'])).toBeNull()
    expect(readHosts({ 'nas.lan': 42 })).toBeNull()
    expect(readHosts({ 'nas.lan': [1] })).toBeNull()
    expect(readHosts('nas.lan')).toBeNull()
  })
})

describe('writeHosts', () => {
  it('writes one address as a string, several as a list, and a list read as one kept a list', () => {
    expect(writeHosts([row('nas.lan', ['192.168.1.10']), row('tv.lan', ['a', 'b']), row('one.lan', ['10.0.0.1'], true)], undefined)).toEqual({
      'nas.lan': '192.168.1.10',
      'tv.lan': ['a', 'b'],
      'one.lan': ['10.0.0.1'],
    })
  })

  it('gives back the value read on an unchanged save, and no key for no rows', () => {
    const original = { 'nas.lan': ['192.168.1.10'] }
    expect(writeHosts(readHosts(original)!, original)).toBe(original)
    const empty = {}
    expect(writeHosts([], empty)).toBe(empty)
    expect(writeHosts([], { 'nas.lan': '1.1.1.1' })).toBeUndefined()
    expect(writeHosts([], undefined)).toBeUndefined()
  })

  it('leaves out an unnamed row and a repeated name, which the section reports', () => {
    const rows = [row('', ['1.1.1.1']), row('a.lan', ['10.0.0.1']), row('a.lan', ['10.0.0.2'])]
    expect(writeHosts(rows, undefined)).toEqual({ 'a.lan': '10.0.0.1' })
    expect(unwritable(rows)).toEqual({ kind: 'noName' })
    expect(unwritable(rows.slice(1))).toEqual({ kind: 'sameName', name: 'a.lan' })
    expect(unwritable(rows.slice(1, 2))).toBeNull()
  })

  it('keeps a __proto__ host a plain key', () => {
    const out = writeHosts([row('__proto__', ['1.1.1.1'])], undefined) as Record<string, unknown>
    expect(Object.keys(out)).toEqual(['__proto__'])
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
  })
})
