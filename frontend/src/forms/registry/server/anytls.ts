import { ANY_WRAPPER, alias, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'
import { ANYTLS_USER_FIELDS } from '../nested'

// Should sit inside TLS or Reality (specs/research/shoes-protocols.md §11).
export const anytls: ProtocolSpec = {
  type: 'anytls',
  sides: ['server', 'client'],
  docs: docs('anytls'),
  titleKey: 'forms.protocol.anytls',
  wrappers: ANY_WRAPPER,
  clientWrappers: ANY_WRAPPER,
  fields: {
    server: [
      main('users', { help: true, fields: ANYTLS_USER_FIELDS, item: 'user' }),
      alias('user', 'users'),
      more('padding_scheme', { widget: 'string-list', help: true }),
      alias('padding', 'padding_scheme'),
      more('udp_enabled', { help: true }),
      more('fallback', { help: true }),
    ],
    client: [
      main('password', { widget: 'secret', label: 'clientPassword', help: true }),
      more('padding_scheme', { widget: 'string-list', help: true }),
      more('udp_enabled', { help: true }),
    ],
  },
}
