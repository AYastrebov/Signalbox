import { alias, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// Only inside a TLS or Reality target (validate.rs:1772-1778 at v0.3.6), whose ALPN should
// offer h2 (specs/research/shoes-protocols.md §12).
export const naiveproxy: ProtocolSpec = {
  type: 'naiveproxy',
  aliases: ['naive'],
  sides: ['server'],
  docs: docs('naiveproxy'),
  titleKey: 'forms.protocol.naiveproxy',
  wrappers: ['tls', 'reality'],
  fields: {
    server: [
      main('users', { label: 'naiveUsers', help: true }),
      alias('user', 'users'),
      more('padding', { label: 'naivePadding', help: true }),
      more('fallback', { label: 'naiveFallback', help: true }),
      more('udp_enabled', { label: 'udpOverTcp', help: true }),
    ],
    client: [],
  },
}
