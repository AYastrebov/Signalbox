import { ANY_WRAPPER, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// Server side: `encryption` is rejected on a server (it is the client's half of
// native encryption), `decryption` and `fallback` exclude each other, and
// native `vision` needs `decryption` (specs/research/shoes-protocols.md §8).
export const vless: ProtocolSpec = {
  type: 'vless',
  sides: ['server'],
  docs: docs('vless'),
  titleKey: 'forms.protocol.vless',
  wrappers: ANY_WRAPPER,
  fields: {
    server: [
      main('user_id', { widget: 'generate', generate: 'uuid', help: true }),
      more('decryption', { widget: 'generate', generate: 'vless-encryption', help: true }),
      more('vision', { widget: 'modifier', label: 'vlessVision', help: true }),
      more('encryption_limits', { help: true }),
      more('udp_enabled', { widget: 'modifier', label: 'xudp', help: true }),
      more('fallback', { help: true }),
    ],
    client: [],
  },
}
