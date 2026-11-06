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
  SHADOWTLS_LOCAL_FIELDS,
  SHADOWTLS_REMOTE_FIELDS,
  SHADOWTLS_TARGET_FIELDS,
  TLS_TARGET_FIELDS,
  TUN_FIELDS,
  WG_PEER_FIELDS,
  WS_TARGET_FIELDS,
  protocolSpec,
  protocolsFor,
} from '..'
import type { FieldSpec } from '../types'

const root = shoes as unknown as Schema
const get = (messages: unknown, key: string) =>
  key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], { forms: (messages as { forms: unknown }).forms })

function schemaKeys(ref: string, type?: string, siblings?: Map<string, string>): string[] {
  const data = type ? new Map([['type', type]]) : siblings
  return [...propertiesOf(expand({ $ref: `#/$defs/${ref}` }, data, root)).keys()].filter((k) => !(type && k === 'type'))
}

/** Every field list the overlay has besides the protocols' own. */
const LISTS: Array<[string, FieldSpec[], () => string[]]> = [
  ['serverEntry', LISTENER_FIELDS, () => schemaKeys('serverEntry')],
  ['tlsServerTarget', TLS_TARGET_FIELDS, () => schemaKeys('tlsServerTarget')],
  ['realityServerTarget', REALITY_TARGET_FIELDS, () => schemaKeys('realityServerTarget')],
  ['serverQuicSettings', QUIC_SETTINGS_FIELDS, () => schemaKeys('serverQuicSettings')],
  ['shadowTlsServerTarget', SHADOWTLS_TARGET_FIELDS, () => schemaKeys('shadowTlsServerTarget')],
  ['shadowTlsHandshake (remote)', SHADOWTLS_REMOTE_FIELDS, () => schemaKeys('shadowTlsHandshake', undefined, new Map([['address', 'a:443']]))],
  ['shadowTlsHandshake (local)', SHADOWTLS_LOCAL_FIELDS, () => schemaKeys('shadowTlsHandshake', undefined, new Map([['cert', 'c']]))],
  ['websocketServerTarget', WS_TARGET_FIELDS, () => schemaKeys('websocketServerTarget')],
  ['wireguardPeer', WG_PEER_FIELDS, () => schemaKeys('wireguardPeer')],
  ['tunEntry', TUN_FIELDS, () => schemaKeys('tunEntry')],
]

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
  it('claims every server protocol in the schema', () => {
    expect(SERVER_PROTOCOLS.map((p) => p.type)).toEqual([
      'vless', 'hysteria2', 'tuic', 'trojan', 'shadowsocks', 'anytls', 'socks', 'http', 'mixed',
      'vmess', 'snell', 'naiveproxy', 'wireguard', 'portforward', 'tls', 'websocket', 'xhttp',
    ])
    const types = (root.$defs as Record<string, Schema>).serverProtocol as { properties: { type: { enum: string[] } } }
    for (const t of types.properties.type.enum) expect(protocolSpec(t), t).toBeDefined()
  })

  it('offers only legal combinations inside each wrapper', () => {
    const inside = (parent: Parameters<typeof protocolsFor>[0]) => protocolsFor(parent).map((p) => p.type)
    // Never nested: TLS itself, the QUIC-only protocols and WireGuard (validate.rs:1750-1760).
    for (const parent of ['tls', 'reality', 'shadowtls', 'websocket', 'xhttp'] as const) {
      for (const top of ['tls', 'hysteria2', 'tuic', 'wireguard']) expect(inside(parent), `${top} in ${parent}`).not.toContain(top)
    }
    // NaiveProxy only in TLS or Reality (validate.rs:1772-1778).
    expect(inside('shadowtls')).not.toContain('naiveproxy')
    expect(inside('websocket')).not.toContain('naiveproxy')
    expect(inside('tls')).toContain('naiveproxy')
    // WebSocket and ShadowTLS can't wrap XHTTP (xhttp.rs:553-575); nothing wraps itself.
    expect(inside('websocket')).not.toContain('xhttp')
    expect(inside('shadowtls')).not.toContain('xhttp')
    expect(inside('websocket')).not.toContain('websocket')
    expect(inside('xhttp')).not.toContain('xhttp')
    expect(inside(undefined)).toEqual(SERVER_PROTOCOLS.map((p) => p.type))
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

  for (const [label, fields, keys] of LISTS) {
    it(`places every ${label} property`, () => checkPlaced(label, fields, keys()))
  }

  it('shows at least one field by default', () => {
    for (const p of SERVER_PROTOCOLS) expect(p.fields.server.some((f) => f.section === 'main'), p.type).toBe(true)
    for (const [label, list] of LISTS) expect(list.some((f) => f.section === 'main'), label).toBe(true)
  })

  it('uses generators only on fields that make sense', () => {
    const all = [...SERVER_PROTOCOLS.flatMap((p) => p.fields.server), ...LISTS.flatMap(([, list]) => list)]
    for (const f of all.filter((x) => x.generate)) expect(f.widget).toBe('generate')
  })

  it('has every label, help text and title in English and Russian', () => {
    const fields = [
      ...SERVER_PROTOCOLS.flatMap((p) => [...p.fields.server, ...p.fields.client]),
      ...LISTS.flatMap(([, list]) => list),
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
