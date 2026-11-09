import { ANY_WRAPPER, alias, docs, main, more } from '../fields'
import type { FieldSpec, ProtocolSpec } from '../types'

// A wrapper: each target, picked by path and headers, carries its own protocol. It sits at the
// top level or inside TLS, Reality or ShadowTLS, and can't wrap XHTTP
// (src/config/types/xhttp.rs:640-648 at v0.3.7).
export const websocket: ProtocolSpec = {
  type: 'websocket',
  aliases: ['ws'],
  sides: ['server', 'client'],
  docs: docs('websocket'),
  titleKey: 'forms.protocol.websocket',
  wrappers: ['tls', 'reality', 'shadowtls'],
  carries: 'targets',
  // The client carries one protocol in any wrapper (validate.rs:1583-1627 at v0.3.7).
  clientWrappers: ANY_WRAPPER,
  clientCarries: 'protocol',
  fields: {
    server: [main('targets', { label: 'wsTargets', help: true }), alias('target', 'targets')],
    client: [
      main('matching_path', { label: 'wsClientPath', help: true }),
      main('protocol'),
      more('matching_headers', { label: 'wsClientHeaders', help: true }),
      more('max_early_data', { label: 'wsClientMaxEarlyData', help: true }),
      more('early_data_header_name', { label: 'wsClientEarlyDataHeader', help: true }),
      more('ping_type', { help: true }),
    ],
  },
}

/**
 * A WebSocket target. `protocol` is the inner protocol, which the form nests itself. Early data
 * (spec 28 B6) sits under More options; forms/early-data.ts checks it.
 */
export const WS_TARGET_FIELDS: FieldSpec[] = [
  main('matching_path', { help: true }),
  main('protocol'),
  more('matching_headers', { help: true }),
  more('max_early_data', { help: true }),
  more('early_data_header_name', { help: true }),
  more('ping_type', { help: true }),
  more('override_rules', { help: true }),
  alias('override_rule', 'override_rules'),
]
