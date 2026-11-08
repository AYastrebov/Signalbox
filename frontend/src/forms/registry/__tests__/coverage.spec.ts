import { describe, expect, it } from 'vitest'
import shoes from '../../../../../schema/shoes-config.v0.3.7.json'
import en from '../../../i18n/locales/en/forms.json'
import ru from '../../../i18n/locales/ru/forms.json'
import { expand, propertiesOf, type Schema } from '../../../lib/schema-walk'
import {
  ACME_CHALLENGE_FIELDS,
  ACME_CHALLENGE_TYPES,
  ACME_DIRECTORIES,
  CACHE_FIELDS,
  CERT_SOURCE_FIELDS,
  CERT_SOURCE_TYPES,
  CONDITION_TYPES,
  DNS_GROUP_FIELDS,
  DNS_PROTOCOLS,
  DNS_SERVER_FIELDS,
  FAKE_IP_FIELDS,
  GLOBAL_LIMIT_FIELDS,
  MATCH_YAML_PREDICATES,
  PEM_FIELDS,
  RULE_FIELDS,
  RULE_FORMAT_DETECT_KEY,
  RULE_GROUP_FIELDS,
  RULE_SOURCE_FIELDS,
  RULE_SOURCE_FORMATS,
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
const LISTS: Array<[string, FieldSpec[], () => string[], string?]> = [
  ['serverEntry', LISTENER_FIELDS, () => schemaKeys('serverEntry')],
  ['tlsServerTarget', TLS_TARGET_FIELDS, () => schemaKeys('tlsServerTarget')],
  ['realityServerTarget', REALITY_TARGET_FIELDS, () => schemaKeys('realityServerTarget')],
  ['serverQuicSettings', QUIC_SETTINGS_FIELDS, () => schemaKeys('serverQuicSettings')],
  ['shadowTlsServerTarget', SHADOWTLS_TARGET_FIELDS, () => schemaKeys('shadowTlsServerTarget')],
  ['shadowTlsHandshake (remote)', SHADOWTLS_REMOTE_FIELDS, () => schemaKeys('shadowTlsHandshake', undefined, new Map([['address', 'a:443']]))],
  ['shadowTlsHandshake (local)', SHADOWTLS_LOCAL_FIELDS, () => schemaKeys('shadowTlsHandshake', undefined, new Map([['cert', 'c']]))],
  ['websocketServerTarget', WS_TARGET_FIELDS, () => schemaKeys('websocketServerTarget'), 'websocketServerTarget'],
  ['wireguardPeer', WG_PEER_FIELDS, () => schemaKeys('wireguardPeer')],
  ['tunEntry', TUN_FIELDS, () => schemaKeys('tunEntry'), 'tunEntry'],
]

/** The keys of a property's own object schema, such as `clientGroupEntry.health_check`. */
function nestedKeys(ref: string, key: string): string[] {
  const outer = propertiesOf(expand({ $ref: `#/$defs/${ref}` }, undefined, root))
  return [...propertiesOf((outer.get(key) ?? []).flatMap((sub) => expand(sub, undefined, root))).keys()]
}

/** The client side's field lists besides the protocols' own. */
const CLIENT_LISTS: Array<[string, FieldSpec[], () => string[], string?]> = [
  ['client', CLIENT_FIELDS, () => schemaKeys('client')],
  ['clientQuicSettings', CLIENT_QUIC_SETTINGS_FIELDS, () => schemaKeys('clientQuicSettings')],
  ['clientGroupEntry', CLIENT_GROUP_FIELDS, () => schemaKeys('clientGroupEntry'), 'clientGroupEntry'],
]

const protocolTypes = (def: string) => ((root.$defs as Record<string, Schema>)[def] as { properties: { type: { enum: string[] } } }).properties.type.enum
const clientTypes = () =>
  ((root.$defs as Record<string, Schema>).clientProtocol as { properties: { type: { enum: string[] } } }).properties.type.enum

/**
 * Checks a list against the schema's keys. `def` names the def (or `<def>.<key>`) whose
 * COVERAGE_EXCEPTIONS the forms leave to YAML for now; those keys must be in the schema and must
 * not be placed. UNTIL_LATER_TASKS names overlay keys a later spec 28 task removes.
 */
function checkPlaced(label: string, fields: FieldSpec[], keys: string[], def?: string) {
  // A protocol def's exceptions name keys of some types, not every type's (the walk checks staleness).
  const shared = def === 'serverProtocol' || def === 'clientProtocol'
  const excepted = def ? exceptedKeys(def).filter((k) => !shared || keys.includes(k)) : []
  const pending = UNTIL_LATER_TASKS.filter((u) => u.list === label).map((u) => u.key)
  const placed = fields.map((f) => f.key).filter((k) => !pending.includes(k))
  for (const k of excepted) {
    expect(keys, `${label}: excepted ${k} is not in the schema`).toContain(k)
    expect(placed, `${label}: excepted ${k} is placed`).not.toContain(k)
  }
  for (const k of pending) {
    expect(fields.map((f) => f.key), `${label}: ${k} is no longer in the overlay; drop it from UNTIL_LATER_TASKS`).toContain(k)
    expect(keys, `${label}: ${k} is in the schema again`).not.toContain(k)
  }
  expect(keys.filter((k) => !placed.includes(k) && !excepted.includes(k)), `${label}: schema properties the overlay doesn't place`).toEqual([])
  expect(placed.filter((k) => !keys.includes(k)), `${label}: overlay keys missing from the schema`).toEqual([])
  expect(new Set(placed).size, `${label}: duplicate keys`).toBe(placed.length)
  for (const f of fields) {
    expect(['main', 'more']).toContain(f.section)
    if (f.aliasOf) expect(placed, `${label}.${f.key} aliases a missing key`).toContain(f.aliasOf)
  }
}

describe('registry coverage against the shoes 0.3.7 schema', () => {
  it('claims every server protocol in the schema', () => {
    expect(SERVER_PROTOCOLS.map((p) => p.type)).toEqual([
      'vless', 'hysteria2', 'tuic', 'trojan', 'shadowsocks', 'anytls', 'socks', 'http', 'mixed',
      'vmess', 'snell', 'naiveproxy', 'wireguard', 'portforward', 'tls', 'websocket', 'xhttp',
    ])
    const types = (root.$defs as Record<string, Schema>).serverProtocol as { properties: { type: { enum: string[] } } }
    for (const t of types.properties.type.enum) {
      if (protocolExcepted('server', t)) expect(protocolSpec(t), `${t} is excepted but claimed`).toBeUndefined()
      else expect(protocolSpec(t), t).toBeDefined()
    }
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
      checkPlaced(spec.type, spec.fields.server, schemaKeys('serverProtocol', spec.type), 'serverProtocol')
    })
    it(`${spec.type} accepts its aliases and a docs URL`, () => {
      expect(spec.docs).toMatch(/^https:\/\/shoes-rs\.github\.io\/protocols\/[a-z0-9-]+\/$/)
      for (const alias of spec.aliases ?? []) expect(protocolSpec(alias)).toBe(spec)
    })
  }

  for (const [label, fields, keys, def] of LISTS) {
    it(`places every ${label} property`, () => checkPlaced(label, fields, keys(), def))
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

describe('client registry coverage against the shoes 0.3.7 schema', () => {
  it('claims every client protocol in the schema, in picker order', () => {
    expect(CLIENT_PROTOCOLS.map((p) => p.type)).toEqual([
      'direct', 'vless', 'vmess', 'trojan', 'shadowsocks', 'snell', 'anytls', 'naiveproxy', 'socks', 'http',
      'wireguard', 'portforward', 'tls', 'reality', 'shadowtls', 'websocket', 'xhttp',
    ])
    for (const t of clientTypes()) {
      if (protocolExcepted('client', t)) expect(clientProtocolSpec(t), `${t} is excepted but claimed`).toBeUndefined()
      else expect(clientProtocolSpec(t), t).toBeDefined()
    }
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
      checkPlaced(`${spec.type} (client)`, spec.fields.client, schemaKeys('clientProtocol', spec.type), 'clientProtocol')
    })
    it(`${spec.type} (client) has a docs URL`, () => {
      expect(spec.docs).toMatch(/^https:\/\/shoes-rs\.github\.io\/protocols\/[a-z0-9-]+\/$/)
    })
  }

  for (const [label, fields, keys, def] of CLIENT_LISTS) {
    it(`places every ${label} property`, () => checkPlaced(label, fields, keys(), def))
  }

  it("keeps health_check's fields only until Task 7 removes Fallback", () => {
    // shoes 0.3.7 has no health_check (groups.rs:137-161): the schema has no such key to check
    // HEALTH_CHECK_FIELDS against. Task 7 (spec 28) deletes the list and this test.
    expect(schemaKeys('clientGroupEntry')).not.toContain('health_check')
    expect(HEALTH_CHECK_FIELDS.map((f) => f.key)).toEqual(['url', 'interval_secs', 'timeout_ms', 'expected_status'])
  })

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

/** The keys of the `oneOf` branch whose `type` is `type` (a certificate source's files or acme). */
function branchKeys(ref: string, type: string): string[] {
  const def = (root.$defs as Record<string, Schema>)[ref] as { properties: Schema; oneOf: Array<{ properties: Record<string, { const?: string }> }> }
  const branch = def.oneOf.find((b) => b.properties.type?.const === type)
  if (!branch) throw new Error(`${ref}: no ${type} branch`)
  return [...new Set([...Object.keys(def.properties), ...Object.keys(branch.properties)])]
}

const defOf = (name: string) => (root.$defs as Record<string, Schema>)[name] as Record<string, unknown>

/** Stage 4's field lists: rule groups, DNS groups, certificates and the global singletons. */
const STAGE4_LISTS: Array<[string, FieldSpec[], () => string[], string?]> = [
  ['ruleGroupEntry', RULE_GROUP_FIELDS, () => schemaKeys('ruleGroupEntry')],
  ['rule', RULE_FIELDS, () => schemaKeys('rule'), 'rule'],
  ['ruleSource', RULE_SOURCE_FIELDS, () => schemaKeys('ruleSource'), 'ruleSource'],
  ['dnsGroupEntry', DNS_GROUP_FIELDS, () => schemaKeys('dnsGroupEntry'), 'dnsGroupEntry'],
  ['dnsServerSpec', DNS_SERVER_FIELDS, () => schemaKeys('dnsServerSpec'), 'dnsServerSpec'],
  ['fakeIp', FAKE_IP_FIELDS, () => schemaKeys('fakeIp')],
  ['certificateSourceEntry (files)', CERT_SOURCE_FIELDS.files, () => branchKeys('certificateSourceEntry', 'files')],
  ['certificateSourceEntry (acme)', CERT_SOURCE_FIELDS.acme, () => branchKeys('certificateSourceEntry', 'acme')],
  ['certificateSourceEntry.challenge', ACME_CHALLENGE_FIELDS, () => nestedKeys('certificateSourceEntry', 'challenge')],
  ['pemEntry', PEM_FIELDS, () => schemaKeys('pemEntry')],
  ['globalSettingsEntry.global_settings', GLOBAL_LIMIT_FIELDS, () => nestedKeys('globalSettingsEntry', 'global_settings'), 'globalSettings'],
  ['cacheFileEntry', CACHE_FIELDS, () => schemaKeys('cacheFileEntry')],
]

describe('stage 4 registry coverage against the shoes 0.3.7 schema', () => {
  for (const [label, fields, keys, def] of STAGE4_LISTS) {
    it(`places every ${label} property`, () => checkPlaced(label, fields, keys(), def))
  }

  it('shows at least one field by default and generates nothing', () => {
    for (const [label, list] of STAGE4_LISTS) {
      expect(list.some((f) => f.section === 'main'), label).toBe(true)
      expect(list.filter((f) => f.generate), label).toEqual([])
    }
  })

  it('labels each alias as its canonical key', () => {
    for (const [label, list] of STAGE4_LISTS) {
      for (const f of list.filter((x) => x.aliasOf)) {
        expect(f.labelKey, `${label}.${f.key}`).toBe(list.find((x) => x.key === f.aliasOf)!.labelKey)
      }
    }
  })

  it('global_settings and its alias global_limits are the settings entry’s only keys', () => {
    expect(schemaKeys('globalSettingsEntry')).toEqual(['global_settings', 'global_limits'])
  })

  it('offers a condition for every mask predicate but all, any and not, in the spec’s order', () => {
    expect(CONDITION_TYPES.map((c) => c.key)).toEqual([
      'domain_suffix', 'domain', 'subdomains', 'domain_pattern', 'domain_keyword', 'domain_regex',
      'ip_cidr', 'destination_port', 'destination_port_range', 'rule_group', 'path', 'any_destination', 'legacy',
    ])
    // `rule_group` is the 0.3.6 predicate; Task 5 (spec 28) makes the condition {rule_source_group}.
    const pending = UNTIL_LATER_TASKS.filter((u) => u.list === 'maskPredicate').map((u) => u.key)
    const predicates = CONDITION_TYPES.filter((c) => c.value !== 'source' && c.value !== 'legacy').map((c) => c.key).filter((k) => !pending.includes(k))
    const placed = [...predicates, ...MATCH_YAML_PREDICATES]
    const keys = schemaKeys('maskPredicate')
    const later = exceptedKeys('maskPredicate').filter((k) => !(MATCH_YAML_PREDICATES as readonly string[]).includes(k))
    for (const k of pending) expect(keys, k).not.toContain(k)
    expect(keys.filter((k) => !placed.includes(k) && !later.includes(k)), 'mask predicates the overlay doesn’t place').toEqual([])
    expect(placed.filter((k) => !keys.includes(k)), 'overlay predicates missing from the schema').toEqual([])
    // A rule-set file condition is a ruleSource, keyed by its `path`.
    expect(schemaKeys('ruleSource')).toContain('path')
  })

  it('the stage 4 unions lead only to covered defs', () => {
    const covered = ['rule', 'ruleSource', 'maskPredicate', 'masks', 'dnsServerSpec', 'clientChains']
    const refs = (name: string) => JSON.stringify(defOf(name)).match(/#\/\$defs\/[A-Za-z]+/g)?.map((r) => r.slice(8)) ?? []
    for (const name of ['rules', 'masks', 'dnsServers']) {
      for (const ref of refs(name)) expect(covered, `${name} → ${ref}`).toContain(ref)
    }
  })

  it('lists every rule-set format, with behavior only on the Mihomo ones and code only on DAT', () => {
    const schemaFormats = ((defOf('ruleSource').properties as Record<string, { enum: unknown[] }>).format.enum).filter((f) => f !== null)
    expect(RULE_SOURCE_FORMATS.map((f) => f.format).sort()).toEqual([...schemaFormats].sort())
    const behaviors = ((defOf('ruleSource').properties as Record<string, { enum: unknown[] }>).behavior.enum)
    for (const f of RULE_SOURCE_FORMATS) {
      for (const b of f.behaviors ?? []) expect(behaviors, `${f.format}: ${b}`).toContain(b)
      expect(f.behavior !== 'none', f.format).toBe(['mrs', 'mihomo_yaml', 'mihomo_text'].includes(f.format))
      expect(!!f.behaviors?.length, f.format).toBe(f.behavior !== 'none')
      expect(f.code, f.format).toBe(f.format.endsWith('_dat'))
      expect(f.extensions.length === 0, f.format).toBe(f.format.endsWith('_dat'))
    }
    expect(RULE_SOURCE_FORMATS.filter((f) => f.attributes).map((f) => f.format)).toEqual(['geosite_dat'])
  })

  it('lists the DNS protocols with shoes’ default ports, and routes as shoes allows', () => {
    expect(DNS_PROTOCOLS.map((p) => [p.scheme, p.port, p.path, p.route])).toEqual([
      ['system', undefined, undefined, 'none'],
      ['udp', 53, undefined, 'direct'],
      ['tcp', 53, undefined, 'any'],
      ['tls', 853, undefined, 'any'],
      ['https', 443, '/dns-query', 'any'],
      ['h3', 443, '/dns-query', 'direct'],
    ])
    expect(DNS_PROTOCOLS.filter((p) => p.nativeCache).map((p) => p.scheme)).toEqual(['system'])
    expect(DNS_PROTOCOLS.filter((p) => p.serverName).map((p) => p.scheme)).toEqual(['tls', 'https', 'h3'])
    // Every example URL in the schema has one of these protocols.
    const examples = ((defOf('dnsServerSpec').anyOf as Array<{ examples?: string[] }>)[0].examples) ?? []
    expect(examples.length).toBeGreaterThan(0)
    for (const url of examples) expect(DNS_PROTOCOLS.map((p) => p.scheme), url).toContain(url === 'system' ? 'system' : url.split('://')[0])
  })

  it('gives each limit the schema’s range and default, with its unit', () => {
    const props = nestedProps('globalSettingsEntry', 'global_settings')
    for (const f of GLOBAL_LIMIT_FIELDS) {
      const s = props[f.key]
      expect([f.min, f.max, f.default], f.key).toEqual([s.minimum, s.maximum, s.default])
      const unit = f.key.endsWith('_secs') ? 'seconds' : f.key.startsWith('quic_') ? 'bytes' : 'count'
      expect(f.unit, f.key).toBe(unit)
    }
  })

  it('offers the schema’s ACME directories and challenge types', () => {
    const acme = (defOf('certificateSourceEntry').oneOf as Array<{ properties: Record<string, { examples?: string[]; properties?: { type: { enum: string[] } } }> }>)
      .find((b) => 'directory_url' in b.properties)!
    expect(ACME_DIRECTORIES.map((d) => d.url)).toEqual(acme.properties.directory_url.examples)
    expect(ACME_CHALLENGE_TYPES.map((c) => c.type)).toEqual(acme.properties.challenge.properties!.type.enum)
    expect(CERT_SOURCE_TYPES.map((c) => c.type)).toEqual((defOf('certificateSourceEntry').properties as Record<string, { enum: string[] }>).type.enum)
  })

  it('has every stage 4 label, help text and title in English and Russian', () => {
    const fields = STAGE4_LISTS.flatMap(([, list]) => list)
    const keys = new Set<string | undefined>([
      ...fields.flatMap((f) => [f.labelKey, f.helpKey]),
      ...CONDITION_TYPES.map((c) => c.labelKey),
      ...RULE_SOURCE_FORMATS.map((f) => f.labelKey),
      RULE_FORMAT_DETECT_KEY,
      ...DNS_PROTOCOLS.map((p) => p.labelKey),
      ...CERT_SOURCE_TYPES.map((c) => c.titleKey),
      ...ACME_CHALLENGE_TYPES.map((c) => c.titleKey),
      ...ACME_DIRECTORIES.map((d) => d.titleKey),
    ])
    keys.delete(undefined)
    expect(keys.size).toBeGreaterThan(80)
    for (const key of keys as Set<string>) {
      for (const [code, messages] of [['en', en], ['ru', ru]] as const) {
        const value = get(messages, key)
        expect(typeof value === 'string' && value.length > 0, `${code}: ${key}`).toBe(true)
      }
    }
  })
})

/** A property's own object properties, raw (with `minimum`, `maximum` and `default`). */
function nestedProps(ref: string, key: string): Record<string, { minimum?: number; maximum?: number; default?: number }> {
  const outer = propertiesOf(expand({ $ref: `#/$defs/${ref}` }, undefined, root))
  const parts = (outer.get(key) ?? []).flatMap((sub) => expand(sub, undefined, root))
  return Object.fromEntries([...propertiesOf(parts)].map(([k, subs]) => [k, subs[0] as { minimum?: number; maximum?: number; default?: number }]))
}

// ---------------------------------------------------------------------------------------------
// Every kind: a walk of every $def reachable from `$defs/entry` (specs/27-protocol-forms.md,
// "Stages" item 5). The blocks above check the lists each stage claims; this one starts at the
// entry and follows the schema everywhere (`$ref`, `allOf`/`oneOf`/`anyOf`, `if`/`then`/`else`,
// `items`, `properties`, `additionalProperties`), so a def no list claims can't slip through.
//
// Each object it meets is placed by one of, in this order:
// - the `fields` of the field it sits under (registry/nested.ts: `tcp_settings`, `h2mux`, …);
// - PLACED_BY, keyed by def (or `<def>.<key>` for a mapping written inline in a def): the
//   registry list a form component renders it with wherever it appears, one per protocol `type`
//   or other branch for a tagged union, or keys a component owns (`owned`, naming it);
// - nothing, and then every key in it must be in COVERAGE_EXCEPTIONS.
// A key is placed when its list has it (an alias counts), a component owns it, or an exception
// names it. Every placed field has its label and help in English and Russian.

/**
 * What the forms deliberately leave to YAML, each with the reason. A stale entry fails the walk.
 * `spec28` marks the keys shoes 0.3.7 added that a later spec 28 item places: a stage A task
 * (`A5`: Task 5 of docs/superpowers/plans/2026-11-08-shoes-0.3.7-stage-a.md), a stage B item
 * (`B1`…`B11`) or `deferred` (specs/28-shoes-0.3.7.md, "Deferred"). Each item removes its own.
 */
const COVERAGE_EXCEPTIONS: Array<{ def: string; property?: string; reason: string; spec28?: string }> = [
  {
    def: 'clashApiEntry',
    reason: "The controller entry stays in main.yaml, which the panel never writes: spec 27, Non-goals (\"`clash_api_*` entries (the controller is the installer's)\") and \"Not in stage 4\".",
  },
  {
    def: 'dnsConfig',
    property: 'fake_ip',
    reason: "A listener's DNS is the system resolver, one DNS group or custom YAML (RouteChoice); fake IP is a DNS group's, on the Routing page, and \"an inline `dns: {fake_ip, servers}` on a listener still opens as custom\" (spec 27, Stage 4, DNS presets).",
  },
  {
    def: 'clientChain',
    property: 'chain',
    reason: '`{chain: [hops]}` is another spelling of a list of hops. The chain editor writes the list; a chain spelled this way opens as YAML in the rule card and as custom rules on a listener, unchanged (spec 27, Stage 3: "an unrecognised `rules` value still opens as custom").',
  },
  ...(['all', 'any', 'not'] as const).map((property) => ({
    def: 'maskPredicate',
    property,
    reason: 'A Match with `all`, `not` or a nested `any` is a YAML block per card (Match as YAML, MATCH_YAML_PREDICATES): spec 27, "Not in stage 4", "Structured editors for `all`/`not` masks".',
  })),
  ...SPEC28_EXCEPTIONS(),
]

/** The keys shoes 0.3.7 added, by the spec 28 item that places them (see COVERAGE_EXCEPTIONS). */
function SPEC28_EXCEPTIONS(): Array<{ def: string; property?: string; reason: string; spec28: string }> {
  const at = (spec28: string, def: string, properties: string[], reason: string) =>
    properties.map((property) => ({ def, property, reason, spec28 }))
  return [
    // Stage A.
    { def: 'ruleSourceGroupEntry', spec28: 'A5', reason: 'stage A, Task 5 (spec 28, Routing): rule-set file groups become rule_source_group entries; until then the kind opens in the YAML editor.' },
    ...at('A5', 'maskPredicate', ['rule_source_group'], 'stage A, Task 5 (spec 28, Routing): the rule-set group condition writes {rule_source_group: x}; today it still offers the 0.3.6 {rule_group}.'),
    ...at('A7', 'clientGroupEntry', ['client_chains', 'client_chain'], 'stage A, Task 7 (spec 28, Exits): the members editor writes wrapped client_chains; until then it writes client_proxies, which 0.3.7 still reads.'),
    // Stage B.
    ...at('B1', 'maskPredicate', ['network', 'protocol'], 'stage B (spec 28 B1): the network and protocol conditions are two condition types to come; until then a rule with them opens as Match as YAML.'),
    ...at('B10', 'maskPredicate', ['masks'], 'stage B (spec 28 B10): a {masks} leaf only matters inside all, any or not, which stay Match as YAML until the nested conditions editor.'),
    ...at('B10', 'rule', ['conditions'], 'stage B (spec 28 B10): `conditions` is 0.3.7\'s spelling of `masks` (types/rules.rs:267), which the rule card writes; the nested conditions editor decides which it writes.'),
    ...at('B11', 'rule', ['path', 'url', 'format', 'behavior', 'code', 'attributes', 'download', 'update_interval'], 'stage B (spec 28 B11): a flat rule-set source beside the action (types/rules.rs:300-322); the rule card writes a source as a condition, and remote sources come with B11.'),
    ...at('B11', 'ruleSource', ['url', 'download', 'update_interval'], 'stage B (spec 28 B11): remote rule sources need the stub check and the longer confirm before a form offers them.'),
    ...at('B2', 'dnsGroupEntry', ['hosts'], 'stage B (spec 28 B2): the hosts editor on DNS groups.'),
    ...at('B2', 'dnsConfig', ['hosts'], 'stage B (spec 28 B2): static hosts on inline DNS; a listener\'s inline dns opens as custom, like fake_ip.'),
    ...at('B3', 'globalSettings', ['ntp', 'rule_cache_dir'], 'stage B (spec 28 B3): the Global page\'s NTP server and rule cache directory.'),
    ...at('B4', 'globalSettings', ['default_dns'], 'stage B (spec 28 B4): the global default DNS, reusing the listener DNS choice.'),
    ...at('B6', 'clientProtocol', ['max_early_data', 'early_data_header_name'], 'stage B (spec 28 B6): WebSocket early data on the client side.'),
    ...at('B6', 'websocketServerTarget', ['max_early_data', 'early_data_header_name'], 'stage B (spec 28 B6): WebSocket early data on a server target, with the 2048-byte default in the help text.'),
    ...at('B7', 'clientProtocol', ['idle_session_check_interval_secs', 'idle_session_timeout_secs', 'min_idle_session', 'disable_reuse'], 'stage B (spec 28 B7): the AnyTLS client\'s session reuse fields under More options.'),
    // Deferred.
    ...at('deferred', 'tunEntry', ['auto_route', 'auto_redirect', 'auto_dns', 'addresses', 'route_address', 'route_exclude_address', 'bootstrap_dns', 'linux', 'dns_hijack'], 'deferred (spec 28): managed TUN forms need a deploy with CAP_NET_ADMIN, nft and /run/shoes; impact.rs knows their restart keys.'),
    ...at('deferred', 'clientProtocol.pool', ['h2_receive_admission'], 'deferred (spec 28): XHTTP pool.h2_receive_admission.'),
    ...at('deferred', 'dnsServerSpec', ['client_chains'], 'deferred (spec 28): the alias of a DNS server\'s client_chain (types/dns.rs:43), which the DNS server card writes.'),
  ]
}

/** Protocol types shoes 0.3.7 added that no registry entry claims yet, by side. */
const PROTOCOL_EXCEPTIONS: Array<{ side: 'server' | 'client'; types: string[]; reason: string; spec28: string }> = [
  { side: 'client', types: ['hysteria2', 'hy2', 'tuic', 'tuicv5'], spec28: 'B5', reason: 'stage B (spec 28 B5): the native QUIC exits, Hysteria2 (Salamander, port hopping) and TUIC.' },
  { side: 'client', types: ['sudoku_mask'], spec28: 'deferred', reason: 'deferred (spec 28): the sudoku_mask wrapper.' },
  { side: 'server', types: ['sudoku_mask'], spec28: 'deferred', reason: 'deferred (spec 28): the sudoku_mask wrapper.' },
]
const protocolExcepted = (side: 'server' | 'client', type: string) => PROTOCOL_EXCEPTIONS.some((e) => e.side === side && e.types.includes(type))

/** The properties COVERAGE_EXCEPTIONS leaves to YAML in one def (or `<def>.<key>`). */
const exceptedKeys = (def: string) => COVERAGE_EXCEPTIONS.filter((e) => e.def === def && e.property).map((e) => e.property!)

/**
 * Overlay keys shoes 0.3.7 no longer has, which a later spec 28 task removes from the registry
 * with its UI: Task 7 Fallback's `health_check`, Task 5 the `{rule_group}` condition.
 */
const UNTIL_LATER_TASKS: Array<{ list: string; key: string; task: string }> = [
  { list: 'clientGroupEntry', key: 'health_check', task: 'A7' },
  { list: 'maskPredicate', key: 'rule_group', task: 'A5' },
]

interface Variant {
  label: string
  fields?: FieldSpec[]
  /** Keys a component renders itself: key → the component. */
  owned?: Record<string, string>
  /** The keys that pick a branch (a protocol's `type`). */
  data?: Map<string, string>
}

const one = (label: string, fields: FieldSpec[]): Variant[] => [{ label, fields }]
const own = (label: string, owner: string, keys: readonly string[]): Variant[] => [{ label, owned: Object.fromEntries(keys.map((k) => [k, owner])) }]

const PLACED_BY: Partial<Record<string, () => Variant[]>> = {
  serverEntry: () => one('serverEntry', LISTENER_FIELDS),
  serverProtocol: () =>
    SERVER_PROTOCOLS.map((p) => ({ label: `serverProtocol (${p.type})`, fields: p.fields.server, owned: { type: 'ProtocolSection' }, data: new Map([['type', p.type]]) })),
  clientProtocol: () =>
    CLIENT_PROTOCOLS.map((p) => ({ label: `clientProtocol (${p.type})`, fields: p.fields.client, owned: { type: 'ProtocolSection' }, data: new Map([['type', p.type]]) })),
  tlsServerTarget: () => one('tlsServerTarget', TLS_TARGET_FIELDS),
  realityServerTarget: () => one('realityServerTarget', REALITY_TARGET_FIELDS),
  serverQuicSettings: () => one('serverQuicSettings', QUIC_SETTINGS_FIELDS),
  shadowTlsServerTarget: () => one('shadowTlsServerTarget', SHADOWTLS_TARGET_FIELDS),
  shadowTlsHandshake: () => [
    { label: 'shadowTlsHandshake (remote)', fields: SHADOWTLS_REMOTE_FIELDS, data: new Map([['address', 'a:443']]) },
    { label: 'shadowTlsHandshake (local)', fields: SHADOWTLS_LOCAL_FIELDS, data: new Map([['cert', 'c']]) },
  ],
  websocketServerTarget: () => one('websocketServerTarget', WS_TARGET_FIELDS),
  wireguardPeer: () => one('wireguardPeer', WG_PEER_FIELDS),
  tunEntry: () => one('tunEntry', TUN_FIELDS),
  client: () => one('client', CLIENT_FIELDS),
  clientQuicSettings: () => one('clientQuicSettings', CLIENT_QUIC_SETTINGS_FIELDS),
  clientGroupEntry: () => one('clientGroupEntry', CLIENT_GROUP_FIELDS),
  ruleGroupEntry: () => one('ruleGroupEntry', RULE_GROUP_FIELDS),
  rule: () => one('rule', RULE_FIELDS),
  ruleSource: () => one('ruleSource', RULE_SOURCE_FIELDS),
  maskPredicate: () => own('maskPredicate', 'ConditionList', CONDITION_TYPES.filter((c) => c.value !== 'source' && c.value !== 'legacy').map((c) => c.key)),
  clientChainHop: () => own('clientChainHop', 'ChainEditor', ['pool']),
  dnsConfig: () => own('dnsConfig', 'RouteChoice', ['servers', 'server']),
  dnsGroupEntry: () => one('dnsGroupEntry', DNS_GROUP_FIELDS),
  dnsServerSpec: () => one('dnsServerSpec', DNS_SERVER_FIELDS),
  fakeIp: () => one('fakeIp', FAKE_IP_FIELDS),
  certificateSourceEntry: () => [
    { label: 'certificateSourceEntry (files)', fields: CERT_SOURCE_FIELDS.files, data: new Map([['type', 'files']]) },
    { label: 'certificateSourceEntry (acme)', fields: CERT_SOURCE_FIELDS.acme, data: new Map([['type', 'acme']]) },
  ],
  'certificateSourceEntry.challenge': () => one('certificateSourceEntry.challenge', ACME_CHALLENGE_FIELDS),
  pemEntry: () => one('pemEntry', PEM_FIELDS),
  // LimitsForm writes global_settings and opens an entry written global_limits, its old name.
  globalSettingsEntry: () => own('globalSettingsEntry', 'LimitsForm', ['global_settings', 'global_limits']),
  'globalSettingsEntry.global_settings': () => one('globalSettingsEntry.global_settings', GLOBAL_LIMIT_FIELDS),
  'globalSettingsEntry.global_limits': () => one('globalSettingsEntry.global_limits', GLOBAL_LIMIT_FIELDS),
  cacheFileEntry: () => one('cacheFileEntry', CACHE_FIELDS),
}

type Node = Record<string, unknown>
const isNode = (v: unknown): v is Node => !!v && typeof v === 'object' && !Array.isArray(v)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/** Whether an `if` holds for a branch's keys; undefined when they can't tell (then both sides are walked). */
function holds(cond: unknown, data?: Map<string, string>): boolean | undefined {
  if (!data || !isNode(cond)) return undefined
  if (Array.isArray(cond.anyOf)) {
    const each = cond.anyOf.map((c) => holds(c, data))
    if (each.includes(true)) return true
    return each.every((r) => r === false) ? false : undefined
  }
  for (const k of arr(cond.required)) if (!data.has(String(k))) return false
  for (const [k, s] of Object.entries(isNode(cond.properties) ? cond.properties : {})) {
    if (!data.has(k) || !isNode(s)) continue
    if (s.const !== undefined && String(s.const) !== data.get(k)) return false
    if (Array.isArray(s.enum) && !s.enum.map(String).includes(data.get(k)!)) return false
  }
  return true
}

/** An inline `oneOf`/`anyOf` branch that pins a branch key to another value doesn't apply. */
const applies = (alt: unknown, data?: Map<string, string>) => holds(isNode(alt) && !alt.$ref ? { properties: alt.properties } : {}, data) !== false

interface Ctx {
  /** The def, or `<def>.<key>` for a mapping written inline in it: what exceptions name. */
  def: string
  label: string
  fields?: FieldSpec[]
  owned?: Record<string, string>
  data?: Map<string, string>
}

function walkEverything() {
  const defs = root.$defs as Record<string, Node>
  const reached = new Set<string>()
  const placedByUsed = new Set<string>()
  const exceptionsUsed = new Set<number>()
  const seen = new Set<string>()
  const unplaced: string[] = []
  const placed: FieldSpec[] = []
  const owners: string[] = []
  /** Each list the walk checked against, with every key the schema has where it was used. */
  const listKeys = new Map<FieldSpec[], { label: string; keys: Set<string> }>()
  const ids = new Map<FieldSpec[], number>()
  const idOf = (list?: FieldSpec[]) => (list ? (ids.get(list) ?? ids.set(list, ids.size + 1).get(list)!) : 0)
  const exception = (def: string, property?: string) => COVERAGE_EXCEPTIONS.findIndex((e) => e.def === def && e.property === property)

  /** An excepted part is left to YAML whole: its defs count as reached, and nothing in it is checked. */
  const reachedInYaml = new Set<string>()
  function reach(node: unknown) {
    if (Array.isArray(node)) return node.forEach(reach)
    if (!isNode(node)) return
    if (typeof node.$ref === 'string') {
      const name = node.$ref.replace('#/$defs/', '')
      reached.add(name)
      if (reachedInYaml.has(name)) return
      reachedInYaml.add(name)
      return reach(defs[name])
    }
    for (const [key, child] of Object.entries(node)) if (key !== 'not' && key !== 'if') reach(child)
  }

  function visitDef(name: string, inherited?: FieldSpec[]) {
    reached.add(name)
    const whole = exception(name)
    if (whole >= 0) {
      exceptionsUsed.add(whole)
      return reach(defs[name])
    }
    const by = PLACED_BY[name]
    if (by && !inherited) placedByUsed.add(name)
    const variants = inherited || !by ? [{ label: name, fields: inherited }] : by()
    for (const v of variants) {
      const key = `${name}|${v.label}|${idOf(v.fields)}`
      if (seen.has(key)) continue
      seen.add(key)
      walk(defs[name], { def: name, label: v.label, fields: v.fields, owned: v.owned, data: v.data })
    }
  }

  function walk(node: unknown, ctx: Ctx) {
    if (!isNode(node)) return
    if (typeof node.$ref === 'string') return visitDef(node.$ref.replace('#/$defs/', ''), ctx.fields)
    for (const alt of arr(node.allOf)) walk(alt, ctx)
    for (const alt of [...arr(node.oneOf), ...arr(node.anyOf)]) if (applies(alt, ctx.data)) walk(alt, ctx)
    if (node.if !== undefined) {
      const ok = holds(node.if, ctx.data)
      if (ok !== false) walk(node.then, ctx)
      if (ok !== true) walk(node.else, ctx)
    }
    walk(node.items, ctx)
    walk(node.additionalProperties, ctx)
    for (const [prop, sub] of Object.entries(isNode(node.properties) ? node.properties : {})) visitProp(prop, sub, ctx)
  }

  function visitProp(prop: string, sub: unknown, ctx: Ctx) {
    const at = `${ctx.label}.${prop}`
    if (ctx.fields) {
      const entry = listKeys.get(ctx.fields) ?? listKeys.set(ctx.fields, { label: ctx.label, keys: new Set() }).get(ctx.fields)!
      entry.keys.add(prop)
    }
    const ex = exception(ctx.def, prop)
    if (ex >= 0) {
      exceptionsUsed.add(ex)
      return reach(sub)
    }
    const spec = ctx.fields?.find((f) => f.key === prop)
    const canonical = spec?.aliasOf ? ctx.fields!.find((f) => f.key === spec.aliasOf) : spec
    const owner = ctx.owned?.[prop]
    if (!spec && !owner) return void unplaced.push(at)
    if (spec) placed.push(spec, ...(canonical ? [canonical] : []))
    if (owner) owners.push(owner)
    const inline = `${ctx.def}.${prop}`
    const by = canonical?.fields ? undefined : PLACED_BY[inline]?.()[0]
    if (by) placedByUsed.add(inline)
    walk(sub, { def: inline, label: at, fields: canonical?.fields ?? by?.fields, owned: by?.owned })
  }

  visitDef('entry')
  return { defs, reached, placedByUsed, exceptionsUsed, unplaced, placed, owners, listKeys }
}

describe('every kind against the shoes 0.3.7 schema', () => {
  const walked = walkEverything()

  it('places every property of every def reachable from entry, in the context it appears in', () => {
    expect(walked.unplaced, 'schema properties the registry neither places nor excepts').toEqual([])
  })

  it('reaches every def from entry', () => {
    expect(Object.keys(walked.defs).filter((d) => !walked.reached.has(d)), 'defs no entry reaches').toEqual([])
  })

  it('has no stale exception or placement', () => {
    expect(COVERAGE_EXCEPTIONS.filter((_, i) => !walked.exceptionsUsed.has(i)), 'exceptions that match nothing').toEqual([])
    expect(Object.keys(PLACED_BY).filter((k) => !walked.placedByUsed.has(k)), 'placements the walk never used').toEqual([])
    for (const e of COVERAGE_EXCEPTIONS) expect(e.reason.length, `${e.def}.${e.property ?? '*'}`).toBeGreaterThan(40)
    for (const e of COVERAGE_EXCEPTIONS.filter((x) => x.spec28)) expect(e.reason, `${e.def}.${e.property ?? '*'}`).toMatch(/^(stage A, Task \d+ \(spec 28|stage B \(spec 28 B\d+\)|deferred \(spec 28\))/)
  })

  it('excepts each protocol type shoes 0.3.7 added that no registry entry claims, and no other', () => {
    const enums = { server: protocolTypes('serverProtocol'), client: protocolTypes('clientProtocol') }
    for (const e of PROTOCOL_EXCEPTIONS) {
      for (const t of e.types) {
        expect(enums[e.side], `${e.side} ${t}`).toContain(t)
        expect(e.side === 'server' ? protocolSpec(t) : clientProtocolSpec(t), `${e.side} ${t} is claimed now`).toBeUndefined()
      }
      expect(e.reason.length).toBeGreaterThan(30)
    }
  })

  it('keeps Match as YAML for exactly the excepted predicates', () => {
    const excepted = COVERAGE_EXCEPTIONS.filter((e) => e.def === 'maskPredicate' && !e.spec28).map((e) => e.property)
    expect(excepted).toEqual([...MATCH_YAML_PREDICATES])
  })

  it('names no key a schema lacks, in any list the walk used', () => {
    for (const [list, { label, keys }] of walked.listKeys) {
      const pending = UNTIL_LATER_TASKS.filter((u) => u.list === label).map((u) => u.key)
      expect(list.map((f) => f.key).filter((k) => !keys.has(k) && !pending.includes(k)), `${label}: overlay keys missing from the schema`).toEqual([])
      expect(new Set(list.map((f) => f.key)).size, `${label}: duplicate keys`).toBe(list.length)
    }
  })

  it('gives every nested group a frame of its own fields, shown by default', () => {
    const nested = walked.placed.filter((f) => f.fields)
    expect(new Set(nested.map((f) => f.key))).toEqual(new Set(['tcp_settings', 'h2mux', 'limits', 'pool', 'resource_limits', 'encryption_limits', 'shadowsocks', 'users']))
    for (const f of nested) {
      expect(f.fields!.every((x) => x.section === 'main'), f.key).toBe(true)
      expect(f.fields!.some((x) => x.fields), `${f.key} nests no deeper`).toBe(false)
    }
    // shoes turns these on when the key is there, even empty (client.rs:18-50, shadowsocks.rs:180-192).
    expect(new Set(nested.filter((f) => f.presence).map((f) => f.key))).toEqual(new Set(['h2mux', 'shadowsocks']))
    expect(new Set(nested.filter((f) => f.item).map((f) => f.key))).toEqual(new Set(['users']))
  })

  it('has every placed label and help text in English and Russian', () => {
    const keys = new Set<string>()
    for (const f of walked.placed) {
      keys.add(f.labelKey)
      if (f.helpKey) keys.add(f.helpKey)
      if (f.item) for (const k of ['legend', 'legendNamed', 'add', 'removeLabelled']) keys.add(`forms.${f.item}.${k}`)
    }
    expect(keys.size).toBeGreaterThan(300)
    for (const key of keys) {
      for (const [code, messages] of [['en', en], ['ru', ru]] as const) {
        const value = get(messages, key)
        expect(typeof value === 'string' && value.length > 0, `${code}: ${key}`).toBe(true)
      }
    }
  })
})
