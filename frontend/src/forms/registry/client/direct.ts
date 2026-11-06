import { docs } from '../fields'
import type { ProtocolSpec } from '../types'

// Connect straight to the destination: no address, no fields. Hop 0 only, never inside another
// protocol (src/tcp/chain_builder.rs:178-187, validate.rs:1329-1335 at v0.3.6). It carries UDP
// (src/client_proxy_chain.rs:81-86).
export const direct: ProtocolSpec = {
  type: 'direct',
  sides: ['client'],
  docs: docs('direct'),
  titleKey: 'forms.protocol.direct',
  hop0: true,
  fields: { server: [], client: [] },
}
