import { docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'
import { XHTTP_LIMITS_FIELDS, XHTTP_POOL_FIELDS } from '../nested'

// A wrapper over HTTP requests. Inside TLS its ALPN must fit http_version; inside Reality
// http_version is auto or h2; h3 needs a top-level QUIC listener whose ALPN is h3. WebSocket
// and ShadowTLS can't wrap it (src/config/types/xhttp.rs:446-575, validate.rs:1046-1058).
export const xhttp: ProtocolSpec = {
  type: 'xhttp',
  aliases: ['splithttp'],
  sides: ['server', 'client'],
  docs: docs('xhttp'),
  titleKey: 'forms.protocol.xhttp',
  wrappers: ['tls', 'reality'],
  carries: 'protocol',
  // The client sits at the top level or directly inside TLS or Reality, never in ShadowTLS,
  // WebSocket or another XHTTP (src/xhttp/connector.rs:118-210 at v0.3.6). Over QUIC it is hop 0
  // only (src/tcp/chain_builder.rs:175-177), which the field rules check.
  clientWrappers: ['tls', 'reality'],
  clientCarries: 'protocol',
  fields: {
    server: [
      main('path', { label: 'xhttpPath', help: true }),
      main('protocol'),
      main('mode', { label: 'xhttpMode', help: true }),
      more('host', { label: 'xhttpHost', help: true }),
      more('http_version', { help: true }),
      more('matching_headers', { help: true }),
      more('x_padding_bytes', { help: true }),
      more('sc_max_each_post_bytes', { help: true }),
      more('sc_max_buffered_posts', { help: true }),
      more('sc_stream_up_server_secs', { help: true }),
      more('server_max_header_bytes', { help: true }),
      more('no_sse_header', { help: true }),
      more('limits', { label: 'xhttpLimits', help: true, fields: XHTTP_LIMITS_FIELDS }),
    ],
    client: [
      main('path', { label: 'xhttpPath', help: true }),
      main('protocol'),
      main('mode', { label: 'xhttpClientMode', help: true }),
      more('host', { label: 'xhttpClientHost', help: true }),
      more('http_version', { label: 'xhttpClientVersion', help: true }),
      more('headers', { label: 'xhttpHeaders', help: true }),
      more('x_padding_bytes', { label: 'xhttpRequestPadding', help: true }),
      more('sc_max_each_post_bytes', { help: true }),
      more('sc_min_posts_interval_ms', { help: true }),
      more('no_grpc_header', { help: true }),
      more('download_idle_timeout_secs', { help: true }),
      more('packet_pipeline_depth', { help: true }),
      more('pool', { label: 'xhttpPool', help: true, fields: XHTTP_POOL_FIELDS }),
      more('limits', { label: 'xhttpLimits', help: true, fields: XHTTP_LIMITS_FIELDS }),
    ],
  },
}
