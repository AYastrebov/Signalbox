import { ANY_WRAPPER, docs, main, more } from '../fields'
import type { ProtocolSpec } from '../types'

// Snell v3: an AEAD cipher and a password, read the way Shadowsocks reads them. The docs list
// aes-128-gcm, aes-256-gcm and chacha20-ietf-poly1305 (specs/research/shoes-protocols.md §7).
export const snell: ProtocolSpec = {
  type: 'snell',
  sides: ['server', 'client'],
  docs: docs('snell'),
  titleKey: 'forms.protocol.snell',
  wrappers: ANY_WRAPPER,
  clientWrappers: ANY_WRAPPER,
  fields: {
    server: [
      main('cipher', { label: 'snellCipher', help: true }),
      main('password', { widget: 'secret', help: true }),
      more('udp_enabled', { help: true }),
    ],
    client: [
      main('cipher', { label: 'snellCipher', help: true }),
      main('password', { widget: 'secret', label: 'clientPassword', help: true }),
      more('udp_enabled', { help: true }),
    ],
  },
}
