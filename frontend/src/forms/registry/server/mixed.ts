import { docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// A local inbound: HTTP and SOCKS5 on one port. Server only.
export const mixed: ProtocolSpec = {
  type: 'mixed',
  aliases: ['http+socks', 'socks+http'],
  sides: ['server'],
  docs: docs('mixed'),
  titleKey: 'forms.protocol.mixed',
  fields: {
    server: [main('username', { help: true }), main('password', { widget: 'secret' }), more('udp_enabled', { help: true })],
    client: [],
  },
}
