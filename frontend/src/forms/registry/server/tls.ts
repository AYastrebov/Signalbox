import { ANY_WRAPPER, alias, docs, main, more } from '../fields'
import type { FieldSpec, ProtocolSpec } from '../types'

// The TLS container: standard targets, Reality and ShadowTLS, picked by SNI.
export const tls: ProtocolSpec = {
  type: 'tls',
  sides: ['server', 'client'],
  // The client is one TLS layer around one protocol; Reality and ShadowTLS are client types of
  // their own (src/config/types/client.rs:187-265 at v0.3.6).
  clientTitleKey: 'forms.protocol.tlsClient',
  clientWrappers: ANY_WRAPPER,
  clientCarries: 'protocol',
  docs: docs('tls'),
  titleKey: 'forms.protocol.tls',
  fields: {
    server: [
      main('tls_targets', { help: true }),
      alias('sni_targets', 'tls_targets'),
      alias('targets', 'tls_targets'),
      main('reality_targets', { help: true }),
      more('default_tls_target', { help: true }),
      alias('default_target', 'default_tls_target'),
      more('shadowtls_targets', { help: true }),
      more('tls_buffer_size', { help: true }),
    ],
    // `cert` and `key` (mTLS) go together (validate.rs:1551-1558); the deprecated
    // `shadowtls_password` refuses Vision and `key_exchange_groups` (client.rs:223-237).
    client: [
      main('sni_hostname', { help: true }),
      main('vision', { widget: 'modifier', label: 'tlsVision', help: true }),
      main('protocol'),
      ...clientTlsFields(),
      more('tls_buffer_size', { help: true }),
      more('shadowtls_password', { widget: 'secret', label: 'shadowtlsPasswordOld', help: true }),
    ],
  },
}

/**
 * A client's TLS settings, shared by the `tls` client and a QUIC client's `quic_settings`
 * (TlsClientConfig, src/config/types/client.rs:598-634, and ClientQuicConfig, transport.rs:96,
 * at v0.3.6). `cert` and `key` are the client's own, for mTLS.
 */
export function clientTlsFields(): FieldSpec[] {
  return [
    more('verify', { label: 'tlsVerify', help: true }),
    more('server_fingerprints', { widget: 'string-list', help: true }),
    alias('server_fingerprint', 'server_fingerprints'),
    more('alpn_protocols', { widget: 'string-list', label: 'clientAlpnProtocols', help: true }),
    alias('alpn_protocol', 'alpn_protocols'),
    more('key_exchange_groups', { help: true }),
    more('cert', { widget: 'certificate', label: 'mtlsCert', help: true }),
    more('key', { widget: 'certificate', label: 'mtlsKey', help: true }),
  ]
}

const nativeCrypto = (v: unknown) => typeof v === 'string' && v !== '' && v !== 'none'

/**
 * Whether a TLS or Reality layer shows its `vision` switch: only where shoes takes it, VLESS
 * directly inside without native decryption (server: validate.rs:1648-1667, pem.rs:286-306) or
 * encryption (client: validate.rs:1274-1300) at v0.3.6. A `vision: true` already there stays
 * shown wherever it is, so the rules' problem on it has a field to sit on.
 */
export function showsVision(layer: Record<string, unknown>, side: 'server' | 'client'): boolean {
  if (layer.vision === true) return true
  const inner = layer.protocol
  if (typeof inner !== 'object' || inner === null || Array.isArray(inner)) return false
  const p = inner as Record<string, unknown>
  return p.type === 'vless' && !nativeCrypto(p[side === 'server' ? 'decryption' : 'encryption'])
}

/** The Reality page on the docs site. */
export const REALITY_DOCS = docs('reality')

/** A `tls_targets` entry. `protocol` is the inner protocol, which the form nests itself. */
export const TLS_TARGET_FIELDS: FieldSpec[] = [
  // One identity: a certificate source, or `cert` and `key` (certificates/mod.rs:645-694).
  main('certificate_source', { widget: 'identity', help: true }),
  main('cert', { widget: 'certificate', help: true }),
  main('key', { widget: 'certificate', help: true }),
  main('vision', { widget: 'modifier', label: 'tlsVision', help: true }),
  main('protocol'),
  more('alpn_protocols', { widget: 'string-list', help: true }),
  alias('alpn_protocol', 'alpn_protocols'),
  more('key_exchange_groups', { help: true }),
  more('client_ca_certs', { widget: 'string-list', help: true }),
  alias('client_ca_cert', 'client_ca_certs'),
  more('client_fingerprints', { widget: 'string-list', help: true }),
  alias('client_fingerprint', 'client_fingerprints'),
  more('override_rules', { help: true }),
  alias('override_rule', 'override_rules'),
]

/** A `reality_targets` entry. The map key is the server name the client sends. */
export const REALITY_TARGET_FIELDS: FieldSpec[] = [
  main('dest', { help: true }),
  main('private_key', { widget: 'generate', generate: 'reality-keypair', help: true }),
  main('short_ids', { widget: 'generate', generate: 'short-id', help: true }),
  alias('short_id', 'short_ids'),
  main('vision', { widget: 'modifier', label: 'tlsVision', help: true }),
  main('protocol'),
  more('mldsa65_seed', { widget: 'generate', generate: 'reality-mldsa65-keypair', help: true }),
  more('max_time_diff', { help: true }),
  more('min_client_version', { help: true }),
  more('max_client_version', { help: true }),
  more('cipher_suites', { help: true }),
  alias('cipher_suite', 'cipher_suites'),
  more('dest_client_chain', { help: true }),
  more('override_rules', { help: true }),
  alias('override_rule', 'override_rules'),
]

/** The ShadowTLS page on the docs site. */
export const SHADOWTLS_DOCS = docs('shadowtls')

/** A `shadowtls_targets` entry. The map key is the server name; `handshake` and `protocol` are nested by the form. */
export const SHADOWTLS_TARGET_FIELDS: FieldSpec[] = [
  main('password', { widget: 'secret', label: 'shadowtlsPassword', help: true }),
  main('handshake', { help: true }),
  main('protocol'),
  more('override_rules', { help: true }),
  alias('override_rule', 'override_rules'),
]

/**
 * A ShadowTLS handshake, in shoes' two forms: remote (a real TLS server's `address`) unless
 * `cert` or `key` is set, then local (server.rs:620-670 at v0.3.6).
 */
export const SHADOWTLS_REMOTE_FIELDS: FieldSpec[] = [
  main('address', { label: 'handshakeAddress', help: true }),
  more('client_chain', { label: 'handshakeChain', help: true }),
  more('client_proxies', { label: 'clientProxies', help: true }),
  alias('client_proxy', 'client_proxies'),
]
export const SHADOWTLS_LOCAL_FIELDS: FieldSpec[] = [
  main('cert', { widget: 'certificate', help: true }),
  main('key', { widget: 'certificate', help: true }),
  more('alpn_protocols', { widget: 'string-list', help: true }),
  alias('alpn_protocol', 'alpn_protocols'),
  more('client_ca_certs', { widget: 'string-list', help: true }),
  alias('client_ca_cert', 'client_ca_certs'),
  more('client_fingerprints', { widget: 'string-list', help: true }),
  alias('client_fingerprint', 'client_fingerprints'),
]
