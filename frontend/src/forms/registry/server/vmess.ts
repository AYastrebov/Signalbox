import { ANY_WRAPPER, alias, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'
import { H2MUX_FIELDS } from '../nested'

// AEAD only: `force_aead` is deprecated and accepts only true (specs/research/shoes-protocols.md §9).
export const vmess: ProtocolSpec = {
  type: 'vmess',
  sides: ['server', 'client'],
  docs: docs('vmess'),
  titleKey: 'forms.protocol.vmess',
  wrappers: ANY_WRAPPER,
  clientWrappers: ANY_WRAPPER,
  fields: {
    server: [
      main('user_id', { widget: 'generate', generate: 'uuid', help: true }),
      main('cipher', { label: 'vmessCipher', help: true }),
      more('udp_enabled', { widget: 'modifier', label: 'xudp', help: true }),
      more('force_aead', { help: true }),
    ],
    client: [
      main('user_id', { label: 'clientUserId', help: true }),
      main('cipher', { label: 'vmessCipher', help: true }),
      more('udp_enabled', { widget: 'modifier', label: 'xudp', help: true }),
      more('h2mux', { help: true, fields: H2MUX_FIELDS, presence: true }),
      more('aead', { help: true }),
      alias('force_aead', 'aead'),
    ],
  },
}
