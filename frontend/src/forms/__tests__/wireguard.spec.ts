import { describe, expect, it } from 'vitest'
import { nextPeerAddress } from '../wireguard'

describe('nextPeerAddress', () => {
  it('takes the first free host in the interface network', () => {
    expect(nextPeerAddress(['10.0.0.1/24'], [])).toBe('10.0.0.2/32')
    expect(nextPeerAddress('10.0.0.1/24', [{ allowed_ips: ['10.0.0.2/32'] }, { allowed_ips: '10.0.0.3/32' }])).toBe('10.0.0.4/32')
    expect(nextPeerAddress(['10.0.0.5/24'], [])).toBe('10.0.0.1/32')
  })

  it('skips IPv6 and single-host interfaces, and gives up on a full network', () => {
    expect(nextPeerAddress(['fd00::1/64', '10.8.0.1/30'], [])).toBe('10.8.0.2/32')
    expect(nextPeerAddress(['10.0.0.1/32'], [])).toBeNull()
    expect(nextPeerAddress(['10.8.0.1/30'], [{ allowed_ips: ['10.8.0.2/32'] }])).toBeNull()
    expect(nextPeerAddress(undefined, [])).toBeNull()
    expect(nextPeerAddress(['nonsense'], [])).toBeNull()
  })
})
