import { ANY_WRAPPER, alias, docs, main } from '../fields'
import type { ProtocolSpec } from '../types'

// Forwards the raw stream to fixed destinations, round-robin (specs/research/shoes-protocols.md §2).
export const portforward: ProtocolSpec = {
  type: 'portforward',
  aliases: ['forward'],
  sides: ['server', 'client'],
  // The client spells it `noop`, not `forward` (src/config/types/client.rs:538 at v0.3.6).
  clientAliases: ['noop'],
  docs: docs('port-forward'),
  titleKey: 'forms.protocol.portforward',
  wrappers: ANY_WRAPPER,
  clientWrappers: ANY_WRAPPER,
  // Passes the stream through, TCP only (src/port_forward_handler.rs:57, tcp_handler.rs:139).
  noUdp: true,
  fields: {
    server: [main('targets', { widget: 'string-list', label: 'forwardTargets', help: true }), alias('target', 'targets')],
    client: [],
  },
}
