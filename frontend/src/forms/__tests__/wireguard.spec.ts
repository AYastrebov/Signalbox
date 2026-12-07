import { describe, expect, it } from 'vitest'
import { freeTunnel, nextPeerAddress } from '../wireguard'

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

describe('freeTunnel', () => {
  it('takes the first 10.77 network nothing overlaps', () => {
    expect(freeTunnel([])).toBe('10.77.0.1/24')
    expect(freeTunnel(['10.0.0.1/24', 'fd00::1/64', 'nonsense'])).toBe('10.77.0.1/24')
    expect(freeTunnel(['10.77.0.1/24', '10.77.1.128/25'])).toBe('10.77.2.1/24')
    expect(freeTunnel(['10.77.0.9/22'])).toBe('10.77.4.1/24')
    expect(freeTunnel(['10.0.0.1/8'])).toBe('10.77.0.1/24')
  })
})
