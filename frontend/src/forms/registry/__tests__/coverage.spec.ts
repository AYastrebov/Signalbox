import { describe, expect, it } from 'vitest'
import shoes from '../../../../../schema/shoes-config.v0.3.6.json'
import en from '../../../i18n/locales/en/forms.json'
import ru from '../../../i18n/locales/ru/forms.json'
import { expand, propertiesOf, type Schema } from '../../../lib/schema-walk'
import {
  CLIENT_FIELDS,
  CLIENT_GROUP_FIELDS,
  CLIENT_PROTOCOLS,
  CLIENT_QUIC_SETTINGS_FIELDS,
  HEALTH_CHECK_FIELDS,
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
  clientProtocolSpec,
  clientProtocolsFor,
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

/** The keys of a property's own object schema, such as `clientGroupEntry.health_check`. */
function nestedKeys(ref: string, key: string): string[] {
  const outer = propertiesOf(expand({ $ref: `#/$defs/${ref}` }, undefined, root))
  return [...propertiesOf((outer.get(key) ?? []).flatMap((sub) => expand(sub, undefined, root))).keys()]
}

/** The client side's field lists besides the protocols' own. */
const CLIENT_LISTS: Array<[string, FieldSpec[], () => string[]]> = [
  ['client', CLIENT_FIELDS, () => schemaKeys('client')],
  ['clientQuicSettings', CLIENT_QUIC_SETTINGS_FIELDS, () => schemaKeys('clientQuicSettings')],
  ['clientGroupEntry', CLIENT_GROUP_FIELDS, () => schemaKeys('clientGroupEntry')],
  ['clientGroupEntry.health_check', HEALTH_CHECK_FIELDS, () => nestedKeys('clientGroupEntry', 'health_check')],
]

const clientTypes = () =>
  ((root.$defs as Record<string, Schema>).clientProtocol as { properties: { type: { enum: string[] } } }).properties.type.enum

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
    // The client side is checked against clientProtocol below.
    it(`${spec.type} (server) places every schema property`, () => {
      checkPlaced(spec.type, spec.fields.server, schemaKeys('serverProtocol', spec.type))
    })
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
      ...CLIENT_PROTOCOLS.flatMap((p) => p.fields.client),
      ...LISTS.flatMap(([, list]) => list),
      ...CLIENT_LISTS.flatMap(([, list]) => list),
    ]
    const titles = [...SERVER_PROTOCOLS, ...CLIENT_PROTOCOLS].flatMap((p) => [p.titleKey, p.clientTitleKey])
    const keys = new Set([...titles, ...fields.flatMap((f) => [f.labelKey, f.helpKey]), 'forms.client.noUdp'])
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

describe('client registry coverage against the shoes 0.3.6 schema', () => {
  it('claims every client protocol in the schema, in picker order', () => {
    expect(CLIENT_PROTOCOLS.map((p) => p.type)).toEqual([
      'direct', 'vless', 'vmess', 'trojan', 'shadowsocks', 'snell', 'anytls', 'naiveproxy', 'socks', 'http',
      'wireguard', 'portforward', 'tls', 'reality', 'shadowtls', 'websocket', 'xhttp',
    ])
    for (const t of clientTypes()) expect(clientProtocolSpec(t), t).toBeDefined()
    for (const p of CLIENT_PROTOCOLS) expect(p.sides, p.type).toContain('client')
  })

  it('accepts only the spellings the client side does', () => {
    for (const alias of ['ss', 'socks5', 'ws', 'splithttp', 'noop', 'naive']) expect(clientProtocolSpec(alias), alias).toBeDefined()
    // `forward` is the server's spelling of port forward; the client's is `noop` (client.rs:538).
    expect(clientProtocolSpec('forward')).toBeUndefined()
    for (const p of CLIENT_PROTOCOLS) {
      for (const alias of p.clientAliases ?? p.aliases ?? []) {
        expect(clientTypes(), `${p.type}: ${alias}`).toContain(alias)
        expect(clientProtocolSpec(alias)).toBe(p)
      }
    }
  })

  it('client picker offers only legal nesting', () => {
    const inside = (parent: Parameters<typeof clientProtocolsFor>[0]) => clientProtocolsFor(parent).map((p) => p.type)
    // direct and WireGuard never sit inside another protocol (validate.rs:1306-1343).
    for (const parent of ['tls', 'reality', 'shadowtls', 'websocket', 'xhttp'] as const) {
      expect(inside(parent), parent).not.toContain('direct')
      expect(inside(parent), parent).not.toContain('wireguard')
      expect(inside(parent), parent).toContain('vless')
    }
    // XHTTP sits directly inside TLS or Reality, never nested in itself, WebSocket or ShadowTLS
    // (xhttp/connector.rs:118-210).
    expect(inside('tls')).toContain('xhttp')
    expect(inside('reality')).toContain('xhttp')
    for (const parent of ['shadowtls', 'websocket', 'xhttp'] as const) expect(inside(parent), parent).not.toContain('xhttp')
    expect(inside(undefined)).toEqual(CLIENT_PROTOCOLS.map((p) => p.type))
    expect(inside(undefined)).toHaveLength(17)
  })

  it('marks the hop-0-only protocols', () => {
    expect(CLIENT_PROTOCOLS.filter((p) => p.hop0).map((p) => p.type)).toEqual(['direct', 'wireguard'])
  })

  it('notes UDP only where the client has no switch for it', () => {
    expect(CLIENT_PROTOCOLS.filter((p) => p.noUdp).map((p) => p.type)).toEqual(['trojan', 'naiveproxy', 'socks', 'http', 'portforward'])
    for (const p of CLIENT_PROTOCOLS.filter((x) => x.noUdp)) {
      expect(p.fields.client.map((f) => f.key), p.type).not.toContain('udp_enabled')
    }
  })

  it('wrappers carry one inner protocol on the client side', () => {
    const wrappers = CLIENT_PROTOCOLS.filter((p) => p.clientCarries).map((p) => p.type)
    expect(wrappers).toEqual(['tls', 'reality', 'shadowtls', 'websocket', 'xhttp'])
    for (const p of CLIENT_PROTOCOLS) {
      expect(p.fields.client.some((f) => f.key === 'protocol'), p.type).toBe(p.clientCarries === 'protocol')
    }
  })

  for (const spec of CLIENT_PROTOCOLS) {
    it(`${spec.type} (client) places every schema property`, () => {
      checkPlaced(`${spec.type} (client)`, spec.fields.client, schemaKeys('clientProtocol', spec.type))
    })
    it(`${spec.type} (client) has a docs URL`, () => {
      expect(spec.docs).toMatch(/^https:\/\/shoes-rs\.github\.io\/protocols\/[a-z0-9-]+\/$/)
    })
  }

  for (const [label, fields, keys] of CLIENT_LISTS) {
    it(`places every ${label} property`, () => checkPlaced(label, fields, keys()))
  }

  it('shows at least one client field by default', () => {
    for (const p of CLIENT_PROTOCOLS.filter((x) => x.fields.client.length)) {
      expect(p.fields.client.some((f) => f.section === 'main'), p.type).toBe(true)
    }
    for (const [label, list] of CLIENT_LISTS) expect(list.some((f) => f.section === 'main'), label).toBe(true)
  })

  it("generates only WireGuard's own key pair on the client side", () => {
    const generated = CLIENT_PROTOCOLS.flatMap((p) => p.fields.client.filter((f) => f.generate).map((f) => [p.type, f.key, f.generate, f.widget]))
    expect(generated).toEqual([['wireguard', 'private_key', 'wireguard-keypair', 'generate']])
    for (const [, list] of CLIENT_LISTS) expect(list.filter((f) => f.generate)).toEqual([])
  })
})
