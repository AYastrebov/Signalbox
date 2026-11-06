import { alias, docs, main, more } from '../fields'
import type { FieldSpec, ProtocolSpec } from '../types'

// A wrapper: each target, picked by path and headers, carries its own protocol. It sits at the
// top level or inside TLS, Reality or ShadowTLS, and can't wrap XHTTP
// (src/config/types/xhttp.rs:567-575 at v0.3.6).
export const websocket: ProtocolSpec = {
  type: 'websocket',
  aliases: ['ws'],
  sides: ['server'],
  docs: docs('websocket'),
  titleKey: 'forms.protocol.websocket',
  wrappers: ['tls', 'reality', 'shadowtls'],
  carries: 'targets',
  fields: {
    server: [main('targets', { label: 'wsTargets', help: true }), alias('target', 'targets')],
    client: [],
  },
}

/** A WebSocket target. `protocol` is the inner protocol, which the form nests itself. */
export const WS_TARGET_FIELDS: FieldSpec[] = [
  main('matching_path', { help: true }),
  main('protocol'),
  more('matching_headers', { help: true }),
  more('ping_type', { help: true }),
  more('override_rules', { help: true }),
  alias('override_rule', 'override_rules'),
]
