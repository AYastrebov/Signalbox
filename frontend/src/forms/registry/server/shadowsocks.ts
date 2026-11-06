import { ANY_WRAPPER, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// The cipher and password go together: 2022 ciphers need a base64 key of the
// cipher's length, which the generator makes (specs/research/shoes-protocols.md §6).
export const shadowsocks: ProtocolSpec = {
  type: 'shadowsocks',
  aliases: ['ss'],
  sides: ['server', 'client'],
  docs: docs('shadowsocks'),
  titleKey: 'forms.protocol.shadowsocks',
  wrappers: ANY_WRAPPER,
  clientWrappers: ANY_WRAPPER,
  fields: {
    server: [
      main('cipher', { help: true }),
      main('password', { widget: 'generate', generate: 'ss2022-password', label: 'ssPassword', help: true }),
      more('udp_enabled', { help: true }),
    ],
    client: [
      main('cipher', { help: true }),
      main('password', { widget: 'secret', label: 'ssClientPassword', help: true }),
      more('udp_enabled', { help: true }),
    ],
  },
}
