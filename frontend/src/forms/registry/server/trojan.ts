import { ANY_WRAPPER, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// Normally inside TLS or Reality. The server has no udp_enabled.
export const trojan: ProtocolSpec = {
  type: 'trojan',
  sides: ['server'],
  docs: docs('trojan'),
  titleKey: 'forms.protocol.trojan',
  wrappers: ANY_WRAPPER,
  fields: {
    server: [main('password', { widget: 'secret', help: true }), more('shadowsocks', { help: true })],
    client: [],
  },
}
