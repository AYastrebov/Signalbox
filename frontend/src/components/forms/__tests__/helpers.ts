import { vi } from 'vitest'
import shoes from '../../../../../schema/shoes-config.panel-0.3.8-2.json'

export const schema = shoes as unknown as object

/** A 32-byte key as base64url without padding, the shape the mock hub accepts. */
export const PRIVATE_KEY = `${'A'.repeat(42)}A`

/** The mocked hub generator shared by every forms spec (see the vi.mock in each file). */
export const generate = vi.fn<(kind: string, body?: object) => Promise<Record<string, string>>>()

export const field = (path: string) => `[data-field="${path}"]`

export function realityEntry(): Record<string, unknown> {
  return {
    name: 'edge',
    address: '0.0.0.0:443',
    protocol: {
      type: 'tls',
      reality_targets: {
        'www.example.com': {
          dest: 'www.example.com:443',
          private_key: PRIVATE_KEY,
          short_ids: ['0123456789abcdef'],
          vision: true,
          protocol: { type: 'vless', user_id: '2f6b2c4e-8a51-4c4c-9a7f-5a0f2c1d7e11' },
        },
      },
    },
  }
}
