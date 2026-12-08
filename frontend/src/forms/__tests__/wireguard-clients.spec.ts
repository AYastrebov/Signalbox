import { describe, expect, it } from 'vitest'
import { clientsNeedingConfigs, isWireguardListener, peerKeys, withoutClient } from '../wireguard-clients'

const peers = [{ public_key: 'a', allowed_ips: ['10.77.0.2/32'] }, { public_key: 'b', allowed_ips: ['10.77.0.3/32'] }]
const entry = (protocol: Record<string, unknown> = {}, top: Record<string, unknown> = {}) => ({
  name: 'awg',
  address: '0.0.0.0:51820',
  protocol: { type: 'wireguard', private_key: 'k', mtu: 1280, peers, amnezia: { jc: 4, s1: 20, h1: '100-200' }, ...protocol },
  ...top,
})

describe('clientsNeedingConfigs', () => {
  it('counts every client when something their configs repeat changes', () => {
    expect(clientsNeedingConfigs(entry(), entry({ private_key: 'other' }))).toBe(2)
    expect(clientsNeedingConfigs(entry(), entry({ mtu: 1400 }))).toBe(2)
    expect(clientsNeedingConfigs(entry(), entry({}, { address: '0.0.0.0:443' }))).toBe(2)
    expect(clientsNeedingConfigs(entry(), entry({ amnezia: { jc: 4, s1: 21, h1: '100-200' } }))).toBe(2)
    expect(clientsNeedingConfigs(entry(), entry({ amnezia: undefined }))).toBe(2)
    expect(clientsNeedingConfigs(entry({ peers: [] }), entry({ mtu: 1400 }), 3)).toBe(3)
    expect(clientsNeedingConfigs(entry(), entry(), 3)).toBe(0)
    // The clients it had, not the ones it gets.
    expect(clientsNeedingConfigs(entry(), entry({ private_key: 'other', peers: [...peers, peers[0]] }))).toBe(2)
  })

  it('counts none for what is the server\'s own, or the same said another way', () => {
    expect(clientsNeedingConfigs(entry(), entry())).toBe(0)
    expect(clientsNeedingConfigs(entry(), entry({}, { name: 'renamed', address: '203.0.113.7:51820' }))).toBe(0)
    expect(clientsNeedingConfigs(entry(), entry({ amnezia: { jc: 9, jmin: 5, jmax: 9, s1: 20, s2: 0, h1: '100-200' } }))).toBe(0)
    expect(clientsNeedingConfigs(entry({ amnezia: { h1: 5 } }), entry({ amnezia: { h1: '5-5' } }))).toBe(0)
    expect(clientsNeedingConfigs(entry({ amnezia: {} }), entry({ amnezia: undefined }))).toBe(0)
    expect(clientsNeedingConfigs(entry(), entry({ peers: [peers[0]] }))).toBe(0)
  })

  it('has nothing to say about other protocols', () => {
    const socks = { address: '0.0.0.0:1080', protocol: { type: 'socks' } }
    expect(clientsNeedingConfigs(socks, { ...socks, address: '0.0.0.0:1081' })).toBe(0)
    expect(clientsNeedingConfigs(entry(), socks)).toBe(0)
  })
})

describe('a listener and its clients', () => {
  it('knows a WireGuard listener from an exit and from other listeners', () => {
    expect(isWireguardListener(entry())).toBe(true)
    expect(isWireguardListener(entry({ type: 'socks' }))).toBe(false)
    expect(isWireguardListener({ client_group: 'a', client_chains: [] })).toBe(false)
    expect(isWireguardListener(null)).toBe(false)
  })

  it('takes one client out and leaves the rest as it was', () => {
    const before = entry()
    expect(withoutClient(before, 'a')).toEqual(entry({ peers: [peers[1]] }))
    expect(before).toEqual(entry())
    expect(withoutClient(before, 'nobody')).toEqual(before)
  })

  it('names its clients by their keys', () => {
    expect(peerKeys(entry())).toEqual(['a', 'b'])
    expect(peerKeys(entry({ peers: undefined }))).toEqual([])
    expect(peerKeys(null)).toEqual([])
  })
})
