import { docs } from '../fields'
import type { ProtocolSpec } from '../types'

// Connect straight to the destination: no address, no fields. Hop 0 only, never inside another
// protocol (src/tcp/chain_builder.rs:120-128, validate.rs:1607-1613 at v0.3.7). It carries UDP
// (src/client_proxy_chain.rs:74-79).
export const direct: ProtocolSpec = {
  type: 'direct',
  sides: ['client'],
  docs: docs('direct'),
  titleKey: 'forms.protocol.direct',
  hop0: true,
  fields: { server: [], client: [] },
}
