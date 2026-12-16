import { describe, expect, it } from 'vitest'
import { groupReferences } from '../entry-references'

// "Not used" is shown from these: a place left out here would make it false (spec 37).
describe('groupReferences', () => {
  it.each([
    ['a listener’s rule', { address: '0.0.0.0:1', protocol: { type: 'socks' }, rules: [{ masks: 'all', action: 'allow', client_chain: 'nl' }] }],
    ['a rule of a TLS target', { address: '0.0.0.0:1', protocol: { type: 'tls', tls_targets: { 'a.example': { override_rules: [{ masks: 'all', action: 'allow', client_chain: 'nl' }], protocol: { type: 'socks' } } } } }],
    ['a listener’s DNS server', { address: '0.0.0.0:1', protocol: { type: 'socks' }, dns: { servers: [{ url: 'tls://1.1.1.1', client_chain: 'nl' }] } }],
    ['a rule group', { rule_group: 'main', rules: [{ masks: 'all', action: 'allow', client_chain: ['nl', 'de'] }] }],
    ['a DNS group’s server', { dns_group: 'd', dns_servers: [{ url: 'tls://1.1.1.1', client_chain: { chain: ['nl'] } }] }],
    ['the default DNS', { global_settings: { default_dns: { servers: [{ url: 'tls://1.1.1.1', client_chain: 'nl' }] } } }],
    ['the default DNS under its old name', { global_limits: { default_dns: { servers: [{ url: 'tls://1.1.1.1', client_chain: 'nl' }] } } }],
    ['a rule-set download', { rule_source_group: 'ads', sources: [{ url: 'https://example.com/ads.srs', download: { client_chain: 'nl' } }] }],
    ['another group, in a pool', { client_group: 'auto', client_chains: [{ chain: [{ pool: ['nl', 'de'] }] }] }],
    ['a WireGuard client’s way to its peer', { client_group: 'wg', client_chains: [{ chain: [{ address: 'a:1', protocol: { type: 'wireguard', peer_client_chain: 'nl' } }] }] }],
  ])('finds one named in %s', (_, entry) => {
    expect(groupReferences(entry)).toContain('nl')
  })

  it('finds none where a rule blocks', () => {
    expect(groupReferences({ rule_group: 'main', rules: [{ masks: 'all', action: 'block', client_chain: 'nl' }] })).toEqual([])
  })
})
