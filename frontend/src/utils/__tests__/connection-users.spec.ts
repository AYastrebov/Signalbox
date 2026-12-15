import { describe, expect, it } from 'vitest'
import type { User, UserListener } from '../../types/hub.generated'
import { userFinder, withUsers } from '../connection-users'
import { underListeners } from '../user-listeners'
import { conn } from './fixtures'

const on = (id: number, more: Partial<UserListener> = {}): UserListener => ({ id, addresses: [], has_config: true, ...more })
const user = (id: string, name: string, listeners: UserListener[] = []): User => ({ id, name, note: '', enabled: true, expires_at: null, quota: null, created_at: 0, access: null, listeners })
const from = (inboundName: string, sourceIP = '203.0.113.5', scope = 'root') => underListeners([conn({ rulePayload: `${inboundName} (${scope}): x`, metadata: { inboundName, sourceIP } })])[0]

const ANNA = '0123456789abcdef'
const BORIS = 'fedcba9876543210'

describe('userFinder', () => {
  it('knows a copy by the id in its name, whatever the listener is called now', () => {
    const find = userFinder([user(ANNA, 'Anna'), user(BORIS, 'Boris')])
    expect(find(from(`hy.${BORIS}.12345678`))).toEqual({ id: BORIS, name: 'Boris' })
    expect(find(from('hy.aaaaaaaaaaaaaaaa.12345678'))).toBeUndefined()
    expect(find(from('hy'))).toBeUndefined()
  })

  it('knows a path by its position on that listener', () => {
    const find = userFinder([user(ANNA, 'Anna', [on(1, { name: 'cdn', position: 0 }), on(2, { position: 4 })]), user(BORIS, 'Boris', [on(1, { name: 'cdn', position: 4 })])])
    const by = (name: string, n: number) => find(from(`${name}.aabbccdd00112233.aabbccdd`, undefined, `root/tls/a/websocket/${n}`))?.name
    expect(by('cdn', 0)).toBe('Anna')
    expect(by('cdn', 4)).toBe('Boris')
    expect(by('cdn', 2)).toBeUndefined()
    // A listener without a name.
    expect(by('listener-2', 4)).toBe('Anna')
  })

  it('knows a WireGuard user by their addresses in the tunnel', () => {
    const find = userFinder([
      user(ANNA, 'Anna', [on(1, { name: 'awg', addresses: ['10.77.0.2/32', 'fd00:0:0:0::2/128'] })]),
      user(BORIS, 'Boris', [on(1, { name: 'awg', addresses: ['10.77.0.3/32', '192.168.7.0/24'] })]),
    ])
    expect(find(from('awg', '10.77.0.2'))?.name).toBe('Anna')
    expect(find(from('awg', 'fd00::2'))?.name).toBe('Anna')
    expect(find(from('awg', '192.168.7.40'))?.name).toBe('Boris')
    // A client that is nobody's, and another listener with the same network.
    expect(find(from('awg', '10.77.0.9'))).toBeUndefined()
    expect(find(from('other', '10.77.0.2'))).toBeUndefined()
  })

  it('names nobody when two listeners without a name could be meant', () => {
    const anna = user(ANNA, 'Anna', [on(1, { addresses: ['10.77.0.2/32'] })])
    expect(userFinder([anna])(from('inbound-3', '10.77.0.2'))?.name).toBe('Anna')
    const boris = user(BORIS, 'Boris', [on(2, { addresses: ['10.77.0.2/32'] })])
    expect(userFinder([anna, boris])(from('inbound-3', '10.77.0.2'))).toBeUndefined()
  })
})

it('leaves what is nobody’s as it is', () => {
  const list = [from('hy'), from(`hy.${ANNA}.12345678`)]
  const [a, b] = withUsers(list, userFinder([user(ANNA, 'Anna')]))
  expect(a).toBe(list[0])
  expect(b.user?.name).toBe('Anna')
  expect(list[1].user).toBeUndefined()
})
