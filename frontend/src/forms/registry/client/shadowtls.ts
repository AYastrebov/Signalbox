import { ANY_WRAPPER, docs, main } from '../fields'
import type { ProtocolSpec } from '../types'

// The ShadowTLS v3 client: a password and the SNI of the handshake server, around one protocol
// (src/config/types/client.rs:507-521 at v0.3.6). UDP is the inner protocol's
// (src/shadow_tls/shadow_tls_client_handler.rs:217-219).
export const shadowtls: ProtocolSpec = {
  type: 'shadowtls',
  sides: ['client'],
  docs: docs('shadowtls'),
  titleKey: 'forms.protocol.shadowtls',
  clientWrappers: ANY_WRAPPER,
  clientCarries: 'protocol',
  fields: {
    server: [],
    client: [
      main('password', { widget: 'secret', label: 'shadowtlsClientPassword', help: true }),
      main('sni_hostname', { label: 'shadowtlsSni', help: true }),
      main('protocol'),
    ],
  },
}
