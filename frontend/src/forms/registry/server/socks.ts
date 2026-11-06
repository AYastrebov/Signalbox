import { ANY_WRAPPER, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// `socks5` is the page slug on the docs site; udp_enabled defaults to true.
export const socks: ProtocolSpec = {
  type: 'socks',
  aliases: ['socks5'],
  sides: ['server'],
  docs: docs('socks5'),
  titleKey: 'forms.protocol.socks',
  wrappers: ANY_WRAPPER,
  fields: {
    server: [main('username', { help: true }), main('password', { widget: 'secret' }), more('udp_enabled', { help: true })],
    client: [],
  },
}
