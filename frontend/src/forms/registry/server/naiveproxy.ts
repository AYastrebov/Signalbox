import { ANY_WRAPPER, alias, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'
import { NAIVE_USER_FIELDS } from '../nested'

// Only inside a TLS or Reality target (validate.rs:2074-2080 at v0.3.7), whose ALPN should
// offer h2 (specs/research/shoes-protocols.md §12).
export const naiveproxy: ProtocolSpec = {
  type: 'naiveproxy',
  aliases: ['naive'],
  sides: ['server', 'client'],
  docs: docs('naiveproxy'),
  titleKey: 'forms.protocol.naiveproxy',
  wrappers: ['tls', 'reality'],
  // The client may sit in any wrapper; the docs say to use it inside TLS. It has no UDP: its
  // handler keeps shoes' default (src/naiveproxy/naive_client_handler.rs:79, tcp_handler.rs:139).
  clientWrappers: ANY_WRAPPER,
  noUdp: true,
  fields: {
    server: [
      main('users', { label: 'naiveUsers', help: true, fields: NAIVE_USER_FIELDS, item: 'user' }),
      alias('user', 'users'),
      more('padding', { label: 'naivePadding', help: true }),
      more('fallback', { label: 'naiveFallback', help: true }),
      more('udp_enabled', { label: 'udpOverTcp', help: true }),
    ],
    client: [
      main('username', { label: 'clientUsername', help: true }),
      main('password', { widget: 'secret', label: 'clientPassword', help: true }),
      more('padding', { label: 'naivePadding', help: true }),
    ],
  },
}
