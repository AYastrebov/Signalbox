import { describe, expect, it } from 'vitest'
import shoes from '../../../../schema/shoes-config.panel-0.3.8-6.json'
import { expand, propertiesOf, sortKeys, type Schema } from '../schema-walk'

const root = shoes as unknown as Schema
const serverEntry = { $ref: '#/$defs/serverEntry' }

describe('propertiesOf', () => {
  it('lists each name once with its schemas, in schema order', () => {
    const props = propertiesOf(expand(serverEntry, undefined, root))
    expect([...props.keys()].slice(0, 6)).toEqual(['name', 'address', 'addresses', 'path', 'path_permissions', 'protocol'])
    expect(props.get('name')).toHaveLength(1)
  })

  it('merges the properties of the branch that applies', () => {
    const parts = expand({ $ref: '#/$defs/serverProtocol' }, new Map([['type', 'hysteria2']]), root)
    expect([...propertiesOf(parts).keys()]).toEqual(['type', 'password', 'udp_enabled'])
  })
})

describe('sortKeys', () => {
  it('puts a server entry in schema order', () => {
    const sorted = sortKeys({ protocol: { type: 'http' }, address: '0.0.0.0:80', name: 'a' }, serverEntry, root)
    expect(Object.keys(sorted as object)).toEqual(['name', 'address', 'protocol'])
  })

  it('keeps unknown keys last, alphabetically', () => {
    const sorted = sortKeys({ zeta: 1, protocol: { type: 'http' }, alpha: 2, name: 'a' }, serverEntry, root)
    expect(Object.keys(sorted as object)).toEqual(['name', 'protocol', 'alpha', 'zeta'])
  })

  it('recurses into the protocol, choosing its branch by type', () => {
    const sorted = sortKeys({ name: 'a', protocol: { udp_enabled: false, password: 'p', type: 'hysteria2' } }, serverEntry, root) as {
      protocol: object
    }
    expect(Object.keys(sorted.protocol)).toEqual(['type', 'password', 'udp_enabled'])
  })

  it('recurses through maps and lists', () => {
    const entry = {
      protocol: {
        type: 'tls',
        tls_targets: { 'a.example': { protocol: { type: 'anytls', users: [{ password: 'p', name: 'n' }] }, key: 'k', cert: 'c' } },
      },
    }
    const sorted = sortKeys(entry, serverEntry, root) as { protocol: { tls_targets: Record<string, { protocol: { users: object[] } }> } }
    const target = sorted.protocol.tls_targets['a.example']
    expect(Object.keys(target)).toEqual(['cert', 'key', 'protocol'])
    expect(Object.keys(target.protocol.users[0])).toEqual(['name', 'password'])
  })

  it('keeps a map in its own key order', () => {
    const entry = { protocol: { type: 'tls', reality_targets: { 'b.example': { dest: 'x:443' }, 'a.example': { dest: 'y:443' } } } }
    const sorted = sortKeys(entry, serverEntry, root) as { protocol: { reality_targets: object } }
    expect(Object.keys(sorted.protocol.reality_targets)).toEqual(['b.example', 'a.example'])
  })

  it('keeps a __proto__ key in a map', () => {
    const entry = JSON.parse('{"protocol":{"type":"tls","tls_targets":{"__proto__":{"cert":"c"},"a":{"cert":"d"}}}}')
    const sorted = sortKeys(entry, serverEntry, root) as { protocol: { tls_targets: object } }
    expect(Object.keys(sorted.protocol.tls_targets)).toEqual(['__proto__', 'a'])
    expect(Object.getPrototypeOf(sorted.protocol.tls_targets)).toBe(Object.prototype)
    expect(JSON.stringify(sorted)).toBe(JSON.stringify(entry))
  })

  it('leaves scalars and arrays of scalars alone', () => {
    expect(sortKeys('x', serverEntry, root)).toBe('x')
    expect(sortKeys({ address: ['b', 'a'] }, serverEntry, root)).toEqual({ address: ['b', 'a'] })
  })
})
