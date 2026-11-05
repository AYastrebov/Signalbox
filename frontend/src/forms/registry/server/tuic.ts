import { docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// The server's canonical tag is `tuicv5`; the research recommends writing
// `tuic`, which both sides accept (specs/research/shoes-protocols.md §14).
export const tuic: ProtocolSpec = {
  type: 'tuic',
  aliases: ['tuicv5'],
  sides: ['server'],
  docs: docs('tuic'),
  titleKey: 'forms.protocol.tuic',
  outermost: true,
  transport: 'quic',
  fields: {
    server: [
      main('uuid', { widget: 'generate', generate: 'uuid', help: true }),
      main('password', { widget: 'secret', help: true }),
      more('zero_rtt_handshake', { help: true }),
    ],
    client: [],
  },
}
