import { docs, main, more } from '../fields'
import type { FieldSpec, ProtocolSpec } from '../types'
import { AMNEZIA_FIELDS, PHOBOS_FIELDS, RESOURCE_LIMITS_FIELDS } from '../nested'

// Top level only, over UDP (the default transport for WireGuard), with a literal ip:port, or no
// address with peer_client_chain, and explicit rules (server.rs:239-285, validate.rs:1203-1242
// at v0.3.7). Peers are a hand-written editor (WireguardPeers.vue), and the AmneziaWG values
// another (AmneziaFields.vue).
export const wireguard: ProtocolSpec = {
  type: 'wireguard',
  sides: ['server', 'client'],
  docs: docs('wireguard'),
  titleKey: 'forms.protocol.wireguard',
  outermost: true,
  // The client is a network connector at hop 0 only, never inside another protocol, and carries
  // UDP itself (src/tcp/tcp_client_handler_factory.rs:55-60, client_proxy_chain.rs:81-86).
  hop0: true,
  fields: {
    server: [
      main('private_key', { widget: 'generate', generate: 'wireguard-keypair', label: 'wgPrivateKey', help: true }),
      main('addresses', { widget: 'string-list', label: 'wgAddresses', help: true }),
      main('amnezia', { label: 'amneziaServer', help: true, fields: AMNEZIA_FIELDS, presence: true }),
      main('peers', { help: true }),
      more('wireguard_name', { help: true }),
      more('mtu', { label: 'wgMtu', help: true }),
      more('bind_interface', { help: true }),
      more('peer_client_chain', { help: true }),
      more('resource_limits', { help: true, fields: RESOURCE_LIMITS_FIELDS }),
    ],
    // The client's own key pair: the public half goes in the server's peer list (PublicKey.vue).
    client: [
      main('private_key', { widget: 'generate', generate: 'wireguard-keypair', label: 'wgClientPrivateKey', help: true }),
      main('public_key', { label: 'wgServerPublicKey', help: true }),
      main('addresses', { widget: 'string-list', label: 'wgClientAddresses', help: true }),
      main('amnezia', { label: 'amneziaClient', help: true, fields: AMNEZIA_FIELDS, presence: true }),
      more('allowed_ips', { widget: 'string-list', label: 'wgClientAllowedIps', help: true }),
      more('pre_shared_key', { widget: 'secret', help: true }),
      more('persistent_keepalive', { help: true }),
      more('mtu', { label: 'wgMtu', help: true }),
      more('phobos', { help: true, fields: PHOBOS_FIELDS, presence: true }),
      more('resource_limits', { help: true, fields: RESOURCE_LIMITS_FIELDS }),
      more('peer_client_chain', { label: 'wgClientChain', help: true }),
    ],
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
