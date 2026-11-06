import { ANY_WRAPPER, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// Normally inside TLS or Reality. The server has no udp_enabled.
export const trojan: ProtocolSpec = {
  type: 'trojan',
  sides: ['server', 'client'],
  docs: docs('trojan'),
  titleKey: 'forms.protocol.trojan',
  wrappers: ANY_WRAPPER,
  clientWrappers: ANY_WRAPPER,
  // The Trojan client has no UDP yet (src/trojan_handler.rs:318-321 at v0.3.6). H2mux on top
  // carries UDP itself (src/h2mux/h2mux_client_handler.rs:79, tcp_client_handler_factory.rs:160),
  // so the form drops the note when `h2mux` is set.
  noUdp: true,
  fields: {
    server: [main('password', { widget: 'secret', help: true }), more('shadowsocks', { help: true })],
    client: [
      main('password', { widget: 'secret', label: 'clientPassword', help: true }),
      more('shadowsocks', { help: true }),
      more('h2mux', { help: true }),
    ],
  },
}
