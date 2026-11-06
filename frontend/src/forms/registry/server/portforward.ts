import { ANY_WRAPPER, alias, docs, main } from '../fields'
import type { ProtocolSpec } from '../types'

// Forwards the raw stream to fixed destinations, round-robin (specs/research/shoes-protocols.md §2).
export const portforward: ProtocolSpec = {
  type: 'portforward',
  aliases: ['forward'],
  sides: ['server'],
  docs: docs('port-forward'),
  titleKey: 'forms.protocol.portforward',
  wrappers: ANY_WRAPPER,
  fields: {
    server: [main('targets', { widget: 'string-list', label: 'forwardTargets', help: true }), alias('target', 'targets')],
    client: [],
  },
}
