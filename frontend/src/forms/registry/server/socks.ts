import { ANY_WRAPPER, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// `socks5` is the page slug on the docs site; udp_enabled defaults to true.
export const socks: ProtocolSpec = {
  type: 'socks',
  aliases: ['socks5'],
  sides: ['server', 'client'],
  docs: docs('socks5'),
  titleKey: 'forms.protocol.socks',
  wrappers: ANY_WRAPPER,
  clientWrappers: ANY_WRAPPER,
  // The SOCKS client is CONNECT only: no UDP ASSOCIATE (src/socks_handler.rs:533, tcp_handler.rs:139).
  noUdp: true,
  fields: {
    server: [main('username', { help: true }), main('password', { widget: 'secret' }), more('udp_enabled', { help: true })],
    client: [main('username', { help: true }), main('password', { widget: 'secret' })],
  },
}
