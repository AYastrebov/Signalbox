import { docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// A wrapper over HTTP requests. Inside TLS its ALPN must fit http_version; inside Reality
// http_version is auto or h2; h3 needs a top-level QUIC listener whose ALPN is h3. WebSocket
// and ShadowTLS can't wrap it (src/config/types/xhttp.rs:446-575, validate.rs:1046-1058).
export const xhttp: ProtocolSpec = {
  type: 'xhttp',
  aliases: ['splithttp'],
  sides: ['server'],
  docs: docs('xhttp'),
  titleKey: 'forms.protocol.xhttp',
  wrappers: ['tls', 'reality'],
  carries: 'protocol',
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
      more('limits', { label: 'xhttpLimits', help: true }),
    ],
    client: [],
  },
}
