// The UI overlay on the generated JSON Schema (specs/27-protocol-forms.md,
// "Registry"): which fields show by default, their widgets, labels, docs links
// and wrap rules. The schema stays the field authority; coverage.spec.ts fails
// when a property is missing here or a label is missing in a locale.
import { alias, main, more } from './fields'
import type { FieldSpec, Parent, ProtocolSpec } from './types'
import { anytls } from './server/anytls'
import { http } from './server/http'
import { HY2_HOPPING_FIELDS, HY2_OBFS_FIELDS, hysteria2 } from './server/hysteria2'
import { mixed } from './server/mixed'
import { shadowsocks } from './server/shadowsocks'
import { socks } from './server/socks'
import { naiveproxy } from './server/naiveproxy'
import { portforward } from './server/portforward'
import { snell } from './server/snell'
import {
  REALITY_DOCS,
  REALITY_TARGET_FIELDS,
  SHADOWTLS_DOCS,
  SHADOWTLS_LOCAL_FIELDS,
  SHADOWTLS_REMOTE_FIELDS,
  SHADOWTLS_TARGET_FIELDS,
  TLS_TARGET_FIELDS,
  clientTlsFields,
  showsVision,
  tls,
} from './server/tls'
import { trojan } from './server/trojan'
import { tuic } from './server/tuic'
import { vless } from './server/vless'
import { vmess } from './server/vmess'
import { WS_TARGET_FIELDS, websocket } from './server/websocket'
import { WG_PEER_FIELDS, wireguard } from './server/wireguard'
import { xhttp } from './server/xhttp'
import { direct } from './client/direct'
import { reality } from './client/reality'
import { shadowtls } from './client/shadowtls'
import { CLIENT_GROUP_FIELDS, GROUP_TYPE_KEYS, PROBE_URL, groupPrefill } from './client/group'
import { TCP_SETTINGS_FIELDS } from './nested'

export * from './types'
export * from './nested'
export { TUN_DOCS, TUN_FIELDS } from './tun'
export {
  CONDITION_TYPES,
  DNS_GROUP_FIELDS,
  DNS_PROTOCOLS,
  DNS_SERVER_FIELDS,
  FAKE_IP_FIELDS,
  MATCH_YAML_PREDICATES,
  RULE_FIELDS,
  RULE_FORMAT_DETECT_KEY,
  RULE_GROUP_FIELDS,
  REMOTE_SOURCE_FIELDS,
  RULE_DOWNLOAD_FIELDS,
  RULE_SOURCE_FIELDS,
  RULE_SOURCE_GROUP_FIELDS,
  RULE_SOURCE_FORMATS,
} from './routing'
export {
  ACME_CHALLENGE_FIELDS,
  ACME_CHALLENGE_TYPES,
  ACME_DEFAULT_DIRECTORY,
  ACME_DIRECTORIES,
  CERT_SOURCE_FIELDS,
  CERT_SOURCE_TYPES,
  PEM_FIELDS,
} from './certificates'
export { CACHE_FIELDS, CACHE_FILE_NAME, GLOBAL_LIMIT_FIELDS, GLOBAL_SETTINGS_FIELDS, NTP_FIELDS, RULE_CACHE_DIR_NAME } from './global'
export {
  CLIENT_GROUP_FIELDS,
  GROUP_TYPE_KEYS,
  HY2_HOPPING_FIELDS,
  HY2_OBFS_FIELDS,
  PROBE_URL,
  groupPrefill,
  REALITY_DOCS,
  REALITY_TARGET_FIELDS,
  SHADOWTLS_DOCS,
  SHADOWTLS_LOCAL_FIELDS,
  SHADOWTLS_REMOTE_FIELDS,
  SHADOWTLS_TARGET_FIELDS,
  TLS_TARGET_FIELDS,
  WG_PEER_FIELDS,
  WS_TARGET_FIELDS,
  showsVision,
}

/**
 * Every server protocol shoes 0.3.7 has but `sudoku_mask` (spec 28 leaves it for later), in the
 * order the picker offers them: the stage-1 common ones, then the stage-2 rest and the wrappers.
 */
export const SERVER_PROTOCOLS: ProtocolSpec[] = [
  vless, hysteria2, tuic, trojan, shadowsocks, anytls, socks, http, mixed,
  vmess, snell, naiveproxy, wireguard, portforward,
  tls, websocket, xhttp,
]

/** The protocols the picker offers inside a wrapper (or at the top level, with no parent). */
export const protocolsFor = (parent?: Parent): ProtocolSpec[] =>
  parent ? SERVER_PROTOCOLS.filter((p) => p.wrappers?.includes(parent)) : SERVER_PROTOCOLS

/** The spec for a `type`, by canonical name or any alias shoes accepts. */
export function protocolSpec(type: string): ProtocolSpec | undefined {
  return SERVER_PROTOCOLS.find((p) => p.type === type || p.aliases?.includes(type))
}

/**
 * The server entry's own keys. `protocol` is the protocol picker and its body,
 * which the form renders itself; `quic_settings` is shown for QUIC listeners.
 */
export const LISTENER_FIELDS: FieldSpec[] = [
  main('name', { help: true }),
  main('address', { widget: 'address', help: true }),
  alias('addresses', 'address'),
  main('protocol'),
  main('transport', { help: true }),
  main('quic_settings', { help: true }),
  main('rules', { help: true }),
  alias('rule', 'rules'),
  more('path', { help: true }),
  more('tcp_settings', { help: true, fields: TCP_SETTINGS_FIELDS }),
  more('dns', { help: true }),
  more('sniff', { help: true }),
]

/** `quic_settings` on a QUIC listener (Hysteria2, TUIC). */
export const QUIC_SETTINGS_FIELDS: FieldSpec[] = [
  // One identity: a certificate source, or `cert` and `key` (certificates/mod.rs:645-694).
  main('certificate_source', { widget: 'identity', help: true }),
  main('cert', { widget: 'certificate', help: true }),
  main('key', { widget: 'certificate', help: true }),
  main('alpn_protocols', { widget: 'string-list', help: true }),
  alias('alpn_protocol', 'alpn_protocols'),
  more('key_exchange_groups', { help: true }),
  more('client_ca_certs', { widget: 'string-list', help: true }),
  alias('client_ca_cert', 'client_ca_certs'),
  more('client_fingerprints', { widget: 'string-list', help: true }),
  alias('client_fingerprint', 'client_fingerprints'),
  more('num_endpoints', { help: true }),
]

/**
 * Every client protocol shoes 0.3.7 has but `sudoku_mask` (spec 28 leaves it for later), in the
 * order the client picker offers them: direct, the proxies, the native QUIC ones (spec 28 B5),
 * the hop-0 and pass-through ones, then the wrappers.
 */
export const CLIENT_PROTOCOLS: ProtocolSpec[] = [
  direct, vless, vmess, trojan, shadowsocks, snell, anytls, naiveproxy, socks, http,
  hysteria2, tuic, wireguard, portforward,
  tls, reality, shadowtls, websocket, xhttp,
]

/** The client protocols the picker offers inside a wrapper (or at the top level, with no parent). */
export const clientProtocolsFor = (parent?: Parent): ProtocolSpec[] =>
  parent ? CLIENT_PROTOCOLS.filter((p) => p.clientWrappers?.includes(parent)) : CLIENT_PROTOCOLS

/** The client spec for a `type`, by canonical name or any alias the client side accepts. */
export function clientProtocolSpec(type: string): ProtocolSpec | undefined {
  return CLIENT_PROTOCOLS.find((p) => p.type === type || (p.clientAliases ?? p.aliases)?.includes(type))
}

/**
 * An inline client's own keys (src/config/types/client.rs:304-364 at v0.3.7). `address` is
 * host:port and not needed for direct; `transport` is tcp unless WireGuard (udp) or QUIC;
 * `quic_settings` goes with `transport: quic`.
 */
export const CLIENT_FIELDS: FieldSpec[] = [
  main('name', { label: 'clientName', help: true }),
  main('address', { label: 'clientAddress', help: true }),
  main('protocol'),
  more('transport', { label: 'clientTransport', help: true }),
  more('bind_interface', { label: 'clientBindInterface', help: true }),
  more('tcp_settings', { help: true, fields: TCP_SETTINGS_FIELDS }),
  more('quic_settings', { label: 'clientQuicSettings', help: true }),
]

/** `quic_settings` on a QUIC client: its TLS settings, minus what only the TLS layer has. */
export const CLIENT_QUIC_SETTINGS_FIELDS: FieldSpec[] = [
  main('sni_hostname', { help: true }),
  ...clientTlsFields(),
]
