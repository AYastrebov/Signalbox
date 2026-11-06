import { ANY_WRAPPER, alias, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// The Reality client (src/config/types/client.rs:481-505 at v0.3.6). `sni_hostname` must be one
// of the server's reality_targets keys and `public_key` the server's; with no `short_id` shoes
// only warns. Vision needs VLESS directly inside (validate.rs:1276-1300, 1318). UDP is the inner
// protocol's (src/reality/reality_client_handler.rs:166-171).
export const reality: ProtocolSpec = {
  type: 'reality',
  sides: ['client'],
  docs: docs('reality'),
  titleKey: 'forms.protocol.reality',
  clientWrappers: ANY_WRAPPER,
  clientCarries: 'protocol',
  fields: {
    server: [],
    client: [
      main('public_key', { label: 'realityPublicKey', help: true }),
      main('short_id', { label: 'realityShortId', help: true }),
      main('sni_hostname', { label: 'realitySni', help: true }),
      main('vision', { widget: 'modifier', label: 'tlsVision', help: true }),
      main('protocol'),
      more('mldsa65_verify', { help: true }),
      more('cipher_suites', { label: 'clientCipherSuites', help: true }),
      alias('cipher_suite', 'cipher_suites'),
    ],
  },
}
