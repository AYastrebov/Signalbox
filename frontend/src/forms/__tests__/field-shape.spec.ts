import { describe, expect, it } from 'vitest'
import shoes from '../../../../schema/shoes-config.panel-0.3.8-1.json'
import { knownKeys, renameKey, shapeOf, sourceKey, withKey } from '../field-shape'
import { LISTENER_FIELDS } from '../registry'
import { expand, propertiesOf, type Schema } from '../../lib/schema-walk'

const root = shoes as unknown as Schema
const prop = (def: string, key: string, type?: string) =>
  propertiesOf(expand({ $ref: `#/$defs/${def}` }, type ? new Map([['type', type]]) : undefined, root)).get(key) ?? []

describe('shapeOf', () => {
  it('reads the control from the schema', () => {
    expect(shapeOf(prop('tunEntry', 'name'), root)).toMatchObject({ kind: 'string', nullable: true })
    // A server's name is read as a String, so `name: null` fails (shoes 0.3.7 types/server.rs:335-339).
    expect(shapeOf(prop('serverEntry', 'name'), root)).toMatchObject({ kind: 'string', nullable: false })
    expect(shapeOf(prop('serverEntry', 'sniff'), root)).toMatchObject({ kind: 'boolean', default: false })
    expect(shapeOf(prop('serverEntry', 'transport'), root)).toMatchObject({ kind: 'enum', values: ['tcp', 'quic', 'udp'] })
    expect(shapeOf(prop('serverQuicSettings', 'alpn_protocols'), root)).toMatchObject({ kind: 'string-list', single: true })
    expect(shapeOf(prop('serverQuicSettings', 'key_exchange_groups'), root)).toMatchObject({ kind: 'enum-list', single: false })
    expect(shapeOf(prop('realityServerTarget', 'max_time_diff'), root)).toMatchObject({ kind: 'number', integer: true, default: 60000 })
    expect(shapeOf(prop('serverEntry', 'rules'), root)).toEqual({ kind: 'yaml' })
    expect(shapeOf(prop('serverProtocol', 'users', 'anytls'), root)).toEqual({ kind: 'yaml' })
  })
})

describe('object helpers', () => {
  it('sets, appends and removes keys in place', () => {
    expect(Object.keys(withKey({ a: 1, b: 2 }, 'a', 3))).toEqual(['a', 'b'])
    expect(withKey({ a: 1 }, 'b', 2)).toEqual({ a: 1, b: 2 })
    expect(withKey({ a: 1, b: 2 }, 'a', undefined)).toEqual({ b: 2 })
    const odd = withKey({}, '__proto__', 1)
    expect(Object.keys(odd)).toEqual(['__proto__'])
    expect(Object.getPrototypeOf(odd)).toBe(Object.prototype)
  })

  it('renames a map key without moving it', () => {
    expect(Object.keys(renameKey({ x: 1, y: 2, z: 3 }, 'y', 'w'))).toEqual(['x', 'w', 'z'])
  })

  it('edits the alias in use, and only that alias counts as known', () => {
    const address = LISTENER_FIELDS.find((f) => f.key === 'address')!
    expect(sourceKey({ addresses: 'x' }, address, LISTENER_FIELDS)).toBe('addresses')
    expect(sourceKey({ address: 'x', addresses: 'y' }, address, LISTENER_FIELDS)).toBe('address')
    expect(sourceKey({}, address, LISTENER_FIELDS)).toBe('address')
    expect(knownKeys({ addresses: 'x' }, LISTENER_FIELDS).has('addresses')).toBe(true)
    expect(knownKeys({ address: 'x', addresses: 'y' }, LISTENER_FIELDS).has('addresses')).toBe(false)
  })
})
