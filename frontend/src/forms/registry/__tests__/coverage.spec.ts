import { describe, expect, it } from 'vitest'
import shoes from '../../../../../schema/shoes-config.v0.3.6.json'
import en from '../../../i18n/locales/en/forms.json'
import ru from '../../../i18n/locales/ru/forms.json'
import { expand, propertiesOf, type Schema } from '../../../lib/schema-walk'
import {
  LISTENER_FIELDS,
  QUIC_SETTINGS_FIELDS,
  REALITY_TARGET_FIELDS,
  SERVER_PROTOCOLS,
  TLS_TARGET_FIELDS,
  protocolSpec,
} from '..'
import type { FieldSpec } from '../types'

const root = shoes as unknown as Schema
const get = (messages: unknown, key: string) =>
  key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], { forms: (messages as { forms: unknown }).forms })

function schemaKeys(ref: string, type?: string): string[] {
  const data = type ? new Map([['type', type]]) : undefined
  return [...propertiesOf(expand({ $ref: `#/$defs/${ref}` }, data, root)).keys()].filter((k) => !(type && k === 'type'))
}

function checkPlaced(label: string, fields: FieldSpec[], keys: string[]) {
  const placed = fields.map((f) => f.key)
  expect(keys.filter((k) => !placed.includes(k)), `${label}: schema properties the overlay doesn't place`).toEqual([])
  expect(placed.filter((k) => !keys.includes(k)), `${label}: overlay keys missing from the schema`).toEqual([])
  expect(new Set(placed).size, `${label}: duplicate keys`).toBe(placed.length)
  for (const f of fields) {
    expect(['main', 'more']).toContain(f.section)
    if (f.aliasOf) expect(placed, `${label}.${f.key} aliases a missing key`).toContain(f.aliasOf)
  }
}

describe('registry coverage against the shoes 0.3.6 schema', () => {
  it('claims the stage-1 protocols', () => {
    expect(SERVER_PROTOCOLS.map((p) => p.type)).toEqual([
      'vless', 'hysteria2', 'tuic', 'trojan', 'shadowsocks', 'anytls', 'socks', 'http', 'mixed', 'tls',
    ])
  })

  for (const spec of SERVER_PROTOCOLS) {
    for (const side of spec.sides) {
      it(`${spec.type} (${side}) places every schema property`, () => {
        checkPlaced(spec.type, spec.fields[side], schemaKeys('serverProtocol', spec.type))
      })
    }
    it(`${spec.type} accepts its aliases and a docs URL`, () => {
      expect(spec.docs).toMatch(/^https:\/\/shoes-rs\.github\.io\/protocols\/[a-z0-9-]+\/$/)
      for (const alias of spec.aliases ?? []) expect(protocolSpec(alias)).toBe(spec)
    })
  }

  it('places every server entry property', () => checkPlaced('serverEntry', LISTENER_FIELDS, schemaKeys('serverEntry')))
  it('places every TLS target property', () => checkPlaced('tlsServerTarget', TLS_TARGET_FIELDS, schemaKeys('tlsServerTarget')))
  it('places every Reality target property', () => checkPlaced('realityServerTarget', REALITY_TARGET_FIELDS, schemaKeys('realityServerTarget')))
  it('places every QUIC settings property', () => checkPlaced('serverQuicSettings', QUIC_SETTINGS_FIELDS, schemaKeys('serverQuicSettings')))

  it('shows at least one field by default', () => {
    for (const p of SERVER_PROTOCOLS) expect(p.fields.server.some((f) => f.section === 'main'), p.type).toBe(true)
    for (const list of [TLS_TARGET_FIELDS, REALITY_TARGET_FIELDS, QUIC_SETTINGS_FIELDS, LISTENER_FIELDS]) {
      expect(list.some((f) => f.section === 'main')).toBe(true)
    }
  })

  it('uses generators only on fields that make sense', () => {
    const all = [...SERVER_PROTOCOLS.flatMap((p) => p.fields.server), ...REALITY_TARGET_FIELDS]
    for (const f of all.filter((x) => x.generate)) expect(f.widget).toBe('generate')
  })

  it('has every label, help text and title in English and Russian', () => {
    const fields = [
      ...SERVER_PROTOCOLS.flatMap((p) => [...p.fields.server, ...p.fields.client]),
      ...LISTENER_FIELDS, ...TLS_TARGET_FIELDS, ...REALITY_TARGET_FIELDS, ...QUIC_SETTINGS_FIELDS,
    ]
    const keys = new Set([...SERVER_PROTOCOLS.map((p) => p.titleKey), ...fields.flatMap((f) => [f.labelKey, f.helpKey])])
    keys.delete(undefined)
    expect(keys.size).toBeGreaterThan(30)
    for (const key of keys as Set<string>) {
      for (const [code, messages] of [['en', en], ['ru', ru]] as const) {
        const value = get(messages, key)
        expect(typeof value === 'string' && value.length > 0, `${code}: ${key}`).toBe(true)
      }
    }
  })
})
