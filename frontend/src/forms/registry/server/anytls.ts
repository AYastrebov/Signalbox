import { ANY_WRAPPER, alias, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// Should sit inside TLS or Reality (specs/research/shoes-protocols.md §11).
export const anytls: ProtocolSpec = {
  type: 'anytls',
  sides: ['server'],
  docs: docs('anytls'),
  titleKey: 'forms.protocol.anytls',
  wrappers: ANY_WRAPPER,
  fields: {
    server: [
      main('users', { help: true }),
      alias('user', 'users'),
      more('padding_scheme', { widget: 'string-list', help: true }),
      alias('padding', 'padding_scheme'),
      more('udp_enabled', { help: true }),
      more('fallback', { help: true }),
    ],
    client: [],
  },
}
