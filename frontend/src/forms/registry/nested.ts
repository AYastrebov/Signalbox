// The small mappings that sit under one field of a listener, a protocol or a TUN: TCP options,
// H2mux, the XHTTP limits and pool, the userspace stack's limits, VLESS encryption limits, the
// Shadowsocks layer inside Trojan, the AnyTLS and NaiveProxy user lists, and AmneziaWG and Phobos on
// WireGuard. Each is a field
// whose `fields` FieldGroup renders as a nested group (SubgroupField.vue), so the coverage test
// can check every key under it. Facts from shoes v0.3.7, paths under src/.
import { main } from './fields'
import type { FieldSpec } from './types'

/** `tcp_settings` (TcpConfig, config/types/transport.rs:56-67): Nagle off unless `no_delay: false`. */
export const TCP_SETTINGS_FIELDS: FieldSpec[] = [main('no_delay', { help: true })]

/**
 * `h2mux` on a VLESS, VMess or Trojan client (H2MuxConfig, config/types/client.rs:18-50): present
 * turns it on, even empty; absent defaults are 4 connections, 4 streams before another opens,
 * no stream cap and no padding (`to_options`).
 */
export const H2MUX_FIELDS: FieldSpec[] = [
  main('max_connections', { label: 'h2muxMaxConnections', help: true }),
  main('min_streams', { label: 'h2muxMinStreams', help: true }),
  main('max_streams', { label: 'h2muxMaxStreams', help: true }),
  main('padding', { label: 'h2muxPadding', help: true }),
]

/**
 * XHTTP `limits`, both sides (XhttpLimits, config/types/xhttp.rs:149-188): every count positive,
 * the optional ones unlimited when absent; `max_requests_per_session` at least 2 and the
 * connection window at least 65535 (`validate`, xhttp.rs:234-274).
 */
export const XHTTP_LIMITS_FIELDS: FieldSpec[] = [
  main('max_sessions', { label: 'xhttpMaxSessions', help: true }),
  main('max_pending_sessions', { label: 'xhttpMaxPendingSessions', help: true }),
  main('max_buffered_bytes', { label: 'xhttpMaxBufferedBytes', help: true }),
  main('max_session_buffered_bytes', { label: 'xhttpMaxSessionBufferedBytes', help: true }),
  main('max_requests_per_connection', { label: 'xhttpMaxRequestsPerConnection', help: true }),
  main('max_requests_per_session', { label: 'xhttpMaxRequestsPerSession', help: true }),
  main('max_requests', { label: 'xhttpMaxRequests', help: true }),
  main('h2_stream_window_bytes', { label: 'xhttpH2StreamWindow', help: true }),
  main('h2_connection_window_bytes', { label: 'xhttpH2ConnectionWindow', help: true }),
  main('setup_timeout_secs', { label: 'xhttpSetupTimeout', help: true }),
  main('packet_timeout_secs', { label: 'xhttpPacketTimeout', help: true }),
  main('response_header_timeout_secs', { label: 'xhttpResponseHeaderTimeout', help: true }),
]

/** The XHTTP client's `pool` (XhttpPool, xhttp.rs:280-300): 3, 64 and 60 s, all positive (:361-366). */
export const XHTTP_POOL_FIELDS: FieldSpec[] = [
  main('max_connections', { label: 'xhttpPoolConnections', help: true }),
  main('max_h1_connections', { label: 'xhttpPoolH1Connections', help: true }),
  main('idle_timeout_secs', { label: 'xhttpPoolIdleTimeout', help: true }),
]

/**
 * `resource_limits` on a TUN and on a WireGuard server or client (TunResourceLimits,
 * config/types/tun.rs:50-92). TUN is unlimited by default; WireGuard fills in its own caps
 * (`device_limits`, config/types/wireguard.rs:429-438).
 */
export const RESOURCE_LIMITS_FIELDS: FieldSpec[] = [
  main('tcp_buffer_size', { label: 'resourceTcpBuffer', help: true }),
  main('tcp_memory_bytes', { label: 'resourceTcpMemory', help: true }),
  main('max_tcp_connections', { label: 'resourceTcpConnections', help: true }),
  main('max_udp_sessions', { label: 'resourceUdpSessions', help: true }),
  main('max_udp_destinations', { label: 'resourceUdpDestinations', help: true }),
  main('max_udp_destinations_per_session', { label: 'resourceUdpDestinationsPerSession', help: true }),
  main('max_udp_queued_bytes', { label: 'resourceUdpQueuedBytes', help: true }),
]

/** A VLESS server's `encryption_limits` (VlessEncryptionLimits, config/types/vless.rs:58-85): positive counts. */
export const ENCRYPTION_LIMITS_FIELDS: FieldSpec[] = [
  main('max_sessions', { label: 'encryptionMaxSessions', help: true }),
  main('max_replays', { label: 'encryptionMaxReplays', help: true }),
  main('max_replays_per_session', { label: 'encryptionMaxReplaysPerSession', help: true }),
]

/**
 * Trojan's optional `shadowsocks` layer (ShadowsocksConfig, config/types/shadowsocks.rs:180-192):
 * a cipher and its password, both required, as on a Shadowsocks listener or client.
 */
export const SS_LAYER_FIELDS: Record<'server' | 'client', FieldSpec[]> = {
  server: [
    main('cipher', { help: true }),
    main('password', { widget: 'generate', generate: 'ss2022-password', label: 'ssPassword', help: true }),
  ],
  client: [main('cipher', { help: true }), main('password', { widget: 'secret', label: 'ssClientPassword', help: true })],
}

/** An AnyTLS server's user (AnyTlsUserConfig, config/types/server.rs:19-26): a password and an optional name. */
export const ANYTLS_USER_FIELDS: FieldSpec[] = [
  main('name', { label: 'userName', help: true }),
  main('password', { widget: 'secret', label: 'userPassword', help: true }),
]

/** A NaiveProxy server's user (NaiveUserConfig, server.rs:28-35): a username, a password and an optional name. */
export const NAIVE_USER_FIELDS: FieldSpec[] = [
  main('name', { label: 'userName', help: true }),
  main('username', { label: 'naiveUsername', help: true }),
  main('password', { widget: 'secret', label: 'userPassword', help: true }),
]

/**
 * `amnezia` on a WireGuard listener or exit (AmneziaSettings, config/types/wireguard_obfuscation.rs
 * at panel-0.3.8-6). AmneziaFields.vue renders them in the groups of AMNEZIA_GROUPS. Labels carry
 * the `.conf` name of each value, for an operator matching an existing server.
 */
const amnezia = (key: string, o: { widget?: 'range' | 'secret'; help?: boolean } = {}) => main(key, { ...o, label: `amnezia.${key.replace(/_(\w)/g, (_, c: string) => c.toUpperCase())}` })

export const AMNEZIA_GROUPS: Array<{ id: 'junk' | 'headers' | 'signatures' | 'v3'; fields: FieldSpec[] }> = [
  { id: 'junk', fields: [amnezia('jc'), amnezia('jmin'), amnezia('jmax')] },
  {
    id: 'headers',
    fields: [
      ...['s1', 's2', 's3'].map((k) => amnezia(k)),
      amnezia('s4', { help: true }),
      ...['h1', 'h2', 'h3', 'h4'].map((k) => amnezia(k, { widget: 'range' })),
    ],
  },
  { id: 'signatures', fields: ['i1', 'i2', 'i3', 'i4', 'i5'].map((k) => amnezia(k)) },
  {
    id: 'v3',
    fields: [
      amnezia('header_protection_key', { widget: 'secret', help: true }),
      amnezia('random_trailers', { help: true }),
      amnezia('content_padding_addition', { widget: 'range', help: true }),
      ...['rekey_after_time', 'rekey_timeout', 'reject_after_time', 'keepalive_timeout', 'max_handshake_attempts'].map((k) => amnezia(k, { widget: 'range' })),
      amnezia('disable_cookies', { help: true }),
    ],
  },
]

export const AMNEZIA_FIELDS: FieldSpec[] = AMNEZIA_GROUPS.flatMap((g) => g.fields)

/**
 * A WireGuard exit's `phobos` (PhobosSettings, same file): the client of a Phobos proxy. shoes has
 * no server side. `key` is masked here and hidden in diffs by its path (forms/secrets.ts): under
 * any other key it is a certificate's key file.
 */
export const PHOBOS_FIELDS: FieldSpec[] = [
  main('key', { widget: 'masked', label: 'phobosKey', help: true }),
  main('masking', { label: 'phobosMasking', help: true }),
  main('max_dummy', { label: 'phobosMaxDummy', help: true }),
  main('obfuscate_bytes', { label: 'phobosObfuscateBytes', help: true }),
  main('media_pt', { label: 'phobosMediaPt', help: true }),
  main('media_ssrc', { label: 'phobosMediaSsrc', help: true }),
  main('media_clock', { label: 'phobosMediaClock', help: true }),
]
