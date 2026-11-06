import { docs, main, more } from '../fields'
import type { FieldSpec, ProtocolSpec } from '../types'

// Top level only, over UDP (the default transport for WireGuard), with a literal ip:port, or no
// address with peer_client_chain, and explicit rules (server.rs:237-283, validate.rs:1002-1035
// at v0.3.6). Peers are a hand-written editor (WireguardPeers.vue).
export const wireguard: ProtocolSpec = {
  type: 'wireguard',
  sides: ['server'],
  docs: docs('wireguard'),
  titleKey: 'forms.protocol.wireguard',
  outermost: true,
  fields: {
    server: [
      main('private_key', { widget: 'generate', generate: 'wireguard-keypair', label: 'wgPrivateKey', help: true }),
      main('addresses', { widget: 'string-list', label: 'wgAddresses', help: true }),
      main('peers', { help: true }),
      more('wireguard_name', { help: true }),
      more('mtu', { label: 'wgMtu', help: true }),
      more('bind_interface', { help: true }),
      more('peer_client_chain', { help: true }),
      more('resource_limits', { help: true }),
    ],
    client: [],
  },
}

/** A WireGuard peer. */
export const WG_PEER_FIELDS: FieldSpec[] = [
  main('public_key', { label: 'wgPublicKey', help: true }),
  main('allowed_ips', { widget: 'string-list', help: true }),
  more('pre_shared_key', { widget: 'secret', help: true }),
  more('endpoint', { label: 'wgEndpoint', help: true }),
  more('persistent_keepalive', { help: true }),
]
