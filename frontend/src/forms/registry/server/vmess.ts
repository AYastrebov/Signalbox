import { ANY_WRAPPER, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// AEAD only: `force_aead` is deprecated and accepts only true (specs/research/shoes-protocols.md §9).
export const vmess: ProtocolSpec = {
  type: 'vmess',
  sides: ['server'],
  docs: docs('vmess'),
  titleKey: 'forms.protocol.vmess',
  wrappers: ANY_WRAPPER,
  fields: {
    server: [
      main('user_id', { widget: 'generate', generate: 'uuid', help: true }),
      main('cipher', { label: 'vmessCipher', help: true }),
      more('udp_enabled', { widget: 'modifier', label: 'xudp', help: true }),
      more('force_aead', { help: true }),
    ],
    client: [],
  },
}
