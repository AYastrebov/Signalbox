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
      // Session reuse (spec 28 B7; src/anytls/anytls_client_pool.rs at v0.3.7): no checks, and a
      // value of 5 or less for either interval means 30.
      more('disable_reuse', { help: true }),
      more('idle_session_check_interval_secs', { label: 'anytlsIdleCheck', help: true }),
      more('idle_session_timeout_secs', { label: 'anytlsIdleTimeout', help: true }),
      more('min_idle_session', { label: 'anytlsMinIdle', help: true }),
    ],
  },
}
