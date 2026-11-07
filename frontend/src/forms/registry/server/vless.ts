import { ANY_WRAPPER, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'
import { ENCRYPTION_LIMITS_FIELDS, H2MUX_FIELDS } from '../nested'

// Server side: `encryption` is rejected on a server (it is the client's half of
// native encryption), `decryption` and `fallback` exclude each other, and
// native `vision` needs `decryption` (specs/research/shoes-protocols.md §8).
export const vless: ProtocolSpec = {
  type: 'vless',
  sides: ['server', 'client'],
  docs: docs('vless'),
  titleKey: 'forms.protocol.vless',
  wrappers: ANY_WRAPPER,
  clientWrappers: ANY_WRAPPER,
  fields: {
    server: [
      main('user_id', { widget: 'generate', generate: 'uuid', help: true }),
      more('decryption', { widget: 'generate', generate: 'vless-encryption', help: true }),
      more('vision', { widget: 'modifier', label: 'vlessVision', help: true }),
      more('encryption_limits', { help: true, fields: ENCRYPTION_LIMITS_FIELDS }),
      more('udp_enabled', { widget: 'modifier', label: 'xudp', help: true }),
      more('fallback', { help: true }),
    ],
    // Client side: `vision` needs native `encryption` (src/vless/vless_client_handler.rs:41-44)
    // and refuses H2mux (src/tcp/tcp_client_handler_factory.rs:125-130 at v0.3.6).
    client: [
      main('user_id', { label: 'clientUserId', help: true }),
      more('encryption', { label: 'vlessEncryption', help: true }),
      more('vision', { widget: 'modifier', label: 'vlessVision', help: true }),
      more('udp_enabled', { widget: 'modifier', label: 'xudp', help: true }),
      more('h2mux', { help: true, fields: H2MUX_FIELDS, presence: true }),
    ],
  },
}
