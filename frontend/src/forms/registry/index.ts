// The UI overlay on the generated JSON Schema (specs/27-protocol-forms.md,
// "Registry"): which fields show by default, their widgets, labels, docs links
// and wrap rules. The schema stays the field authority; coverage.spec.ts fails
// when a property is missing here or a label is missing in a locale.
import { alias, main, more } from './fields'
import type { FieldSpec, ProtocolSpec } from './types'
import { anytls } from './server/anytls'
import { http } from './server/http'
import { hysteria2 } from './server/hysteria2'
import { mixed } from './server/mixed'
import { shadowsocks } from './server/shadowsocks'
import { socks } from './server/socks'
import { REALITY_DOCS, REALITY_TARGET_FIELDS, TLS_TARGET_FIELDS, tls } from './server/tls'
import { trojan } from './server/trojan'
import { tuic } from './server/tuic'
import { vless } from './server/vless'

export * from './types'
export { REALITY_DOCS, REALITY_TARGET_FIELDS, TLS_TARGET_FIELDS }

/** Stage 1: the common server protocols, in the order the picker offers them. */
export const SERVER_PROTOCOLS: ProtocolSpec[] = [vless, hysteria2, tuic, trojan, shadowsocks, anytls, socks, http, mixed, tls]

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
  more('path', { help: true }),
  more('tcp_settings', { help: true }),
  more('rules', { help: true }),
  alias('rule', 'rules'),
  more('dns', { help: true }),
  more('sniff', { help: true }),
]

/** `quic_settings` on a QUIC listener (Hysteria2, TUIC). */
export const QUIC_SETTINGS_FIELDS: FieldSpec[] = [
  main('certificate_source', { help: true }),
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
