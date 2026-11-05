import { docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// Hysteria2 has no obfs or hopping on the server, and must be the outermost
// layer of a QUIC listener (specs/research/shoes-protocols.md §13).
export const hysteria2: ProtocolSpec = {
  type: 'hysteria2',
  sides: ['server'],
  docs: docs('hysteria2'),
  titleKey: 'forms.protocol.hysteria2',
  outermost: true,
  transport: 'quic',
  fields: {
    server: [main('password', { widget: 'secret', help: true }), more('udp_enabled', { help: true })],
    client: [],
  },
}
