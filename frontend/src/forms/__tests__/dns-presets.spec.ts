import { describe, expect, it } from 'vitest'
import { DNS_PRESETS, dnsPresetById } from '../dns-presets'
import { dnsGroupRules, dnsGroupWarnings } from '../routing-rules'
import { validateEntry } from '../validate'

const empty = { ruleGroups: new Map(), dnsGroups: new Map(), clientGroups: new Map(), tuns: new Map() }

describe('DNS_PRESETS', () => {
  it('has Cloudflare, Google, Quad9 and Fake IP for TUN, each DoH on the resolver’s own IP', () => {
    expect(DNS_PRESETS.map((p) => p.id)).toEqual(['cloudflare', 'google', 'quad9', 'fake-ip-tun'])
    expect(DNS_PRESETS.map((p) => p.build([]))).toEqual([
      { dns_group: 'cloudflare', dns_servers: ['https://1.1.1.1/dns-query'] },
      { dns_group: 'google', dns_servers: ['https://8.8.8.8/dns-query'] },
      { dns_group: 'quad9', dns_servers: ['https://9.9.9.9/dns-query'] },
      { dns_group: 'fake-ip', fake_ip: true, dns_servers: ['https://1.1.1.1/dns-query'] },
    ])
  })

  it('presets pass the panel’s rules', () => {
    for (const preset of DNS_PRESETS) {
      const entry = preset.build([])
      expect(dnsGroupRules(entry, empty), preset.id).toEqual([])
      expect(validateEntry(entry, 'dns_group'), preset.id).toEqual([])
      // Literal IPs: no bootstrap needed, so nothing to warn about either.
      expect(dnsGroupWarnings(entry), preset.id).toEqual([])
    }
  })

  it('picks a free name', () => {
    expect(dnsPresetById('cloudflare')!.build(['cloudflare']).dns_group).toBe('cloudflare-2')
    expect(dnsPresetById('nope')).toBeUndefined()
  })
})
