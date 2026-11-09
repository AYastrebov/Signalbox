import { docs, main, more } from '../fields'
import type { FieldSpec, ProtocolSpec } from '../types'

/**
 * Salamander obfuscation on a Hysteria2 client (`obfs`, Obfuscation in
 * src/config/types/quic_client.rs at v0.3.7). `type` has one value, `salamander`, which switching
 * the group on writes (FieldSpec.seed).
 */
export const HY2_OBFS_FIELDS: FieldSpec[] = [main('type', { label: 'obfsType' }), main('password', { widget: 'secret', label: 'salamanderPassword', help: true })]

/** Port hopping on a Hysteria2 client: the server's ports, and one interval or a min/max pair. */
export const HY2_HOPPING_FIELDS: FieldSpec[] = [
  main('ports', { label: 'hoppingPorts', help: true }),
  main('interval_secs', { label: 'hoppingInterval', help: true }),
  main('min_interval_secs', { label: 'hoppingMinInterval', help: true }),
  main('max_interval_secs', { label: 'hoppingMaxInterval', help: true }),
]

// Hysteria2 has no obfs or hopping on the server, and must be the outermost
// layer of a QUIC listener (specs/research/shoes-protocols.md §13). The client is native QUIC:
// its own transport, at hop 0 of a chain only, never inside another protocol
// (src/quic_client/mod.rs:28-42 at v0.3.7, specs/28-shoes-0.3.7.md B5).
export const hysteria2: ProtocolSpec = {
  type: 'hysteria2',
  clientAliases: ['hy2'],
  sides: ['server', 'client'],
  docs: docs('hysteria2'),
  titleKey: 'forms.protocol.hysteria2',
  outermost: true,
  transport: 'quic',
  hop0: true,
  fields: {
    server: [main('password', { widget: 'secret', help: true }), more('udp_enabled', { help: true })],
    client: [
      main('password', { widget: 'secret', label: 'clientPassword', help: true }),
      more('obfs', { label: 'salamander', help: true, fields: HY2_OBFS_FIELDS, presence: true, seed: { type: 'salamander' } }),
      more('hopping', { help: true, fields: HY2_HOPPING_FIELDS, presence: true }),
      more('udp_enabled', { help: true }),
    ],
  },
}
