import { docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// The server's canonical tag is `tuicv5`; the research recommends writing
// `tuic`, which both sides accept (specs/research/shoes-protocols.md §14). The client is native
// QUIC like Hysteria2's: hop 0 only, never inside another protocol (src/quic_client/mod.rs:28-42,
// TuicClientConfig in src/config/types/quic_client.rs at v0.3.7).
export const tuic: ProtocolSpec = {
  type: 'tuic',
  aliases: ['tuicv5'],
  sides: ['server', 'client'],
  docs: docs('tuic'),
  titleKey: 'forms.protocol.tuic',
  outermost: true,
  transport: 'quic',
  hop0: true,
  fields: {
    server: [
      main('uuid', { widget: 'generate', generate: 'uuid', help: true }),
      main('password', { widget: 'secret', help: true }),
      more('zero_rtt_handshake', { help: true }),
    ],
    client: [
      main('uuid', { label: 'clientUserId', help: true }),
      main('password', { widget: 'secret', label: 'clientPassword', help: true }),
      more('udp_relay_mode', { help: true }),
      more('heartbeat_interval_secs', { help: true }),
      more('udp_enabled', { help: true }),
    ],
  },
}
