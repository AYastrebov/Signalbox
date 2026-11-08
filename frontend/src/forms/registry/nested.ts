// The small mappings that sit under one field of a listener, a protocol or a TUN: TCP options,
// H2mux, the XHTTP limits and pool, the userspace stack's limits, VLESS encryption limits, the
// Shadowsocks layer inside Trojan, and the AnyTLS and NaiveProxy user lists. Each is a field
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
