import { ANY_WRAPPER, docs, main } from '../fields'
import type { ProtocolSpec } from '../types'

// Basic auth: set both credentials or neither. Wrap in TLS for HTTPS proxying.
export const http: ProtocolSpec = {
  type: 'http',
  sides: ['server'],
  docs: docs('http'),
  titleKey: 'forms.protocol.http',
  wrappers: ANY_WRAPPER,
  fields: {
    server: [main('username', { help: true }), main('password', { widget: 'secret' })],
    client: [],
  },
}
