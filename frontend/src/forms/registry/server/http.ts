import { ANY_WRAPPER, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// Basic auth: set both credentials or neither. Wrap in TLS for HTTPS proxying.
export const http: ProtocolSpec = {
  type: 'http',
  sides: ['server', 'client'],
  docs: docs('http'),
  titleKey: 'forms.protocol.http',
  wrappers: ANY_WRAPPER,
  clientWrappers: ANY_WRAPPER,
  // The client speaks CONNECT, so TCP only (src/http_handler.rs:677, tcp_handler.rs:139).
  noUdp: true,
  fields: {
    server: [main('username', { help: true }), main('password', { widget: 'secret' })],
    client: [
      main('username', { help: true }),
      main('password', { widget: 'secret' }),
      more('resolve_hostname', { help: true }),
      more('http_version', { label: 'connectHttpVersion', help: true }),
    ],
  },
}
