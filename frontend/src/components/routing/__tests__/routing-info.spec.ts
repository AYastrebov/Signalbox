import { describe, expect, it } from 'vitest'
import type { EntryRow } from '../../../types/hub'
import { dnsGroups, isSourceRow, ruleGroups, summary, usedBy } from '../routing-info'

type Obj = Record<string, unknown>
let n = 0
const row = (kind: string, entry: Obj, extra: Partial<EntryRow> = {}): EntryRow => ({ source: 'panel', id: ++n, index: n, kind, entry, ...extra }) as EntryRow
const names = (rows: EntryRow[]) => rows.map((r) => (r.entry?.name ?? r.entry?.rule_group ?? r.entry?.rule_source_group ?? r.entry?.dns_group) as string)

describe('routing-info', () => {
  it('finds a rule group in rules and override_rules, and a rule-set group in masks, by shape', () => {
    const rows = [
      row('rule_source_group', { rule_source_group: 'ads', rules: ['ads.srs'] }),
      row('rule_group', { rule_group: 'strict', rules: [{ masks: [{ rule_source_group: 'ads' }, 'x.com'], action: 'block' }] }),
      row('server', { name: 'a', address: '0.0.0.0:1', protocol: { type: 'socks' }, rules: 'strict' }),
      row('server', { name: 'b', address: '0.0.0.0:2', protocol: { type: 'tls', tls_targets: { 'x.com': { override_rule: ['strict'] } } } }),
      row('tun', { name: 'c', device_name: 'tun0', rules: [{ masks: { rule_source_group: 'ads' }, action: 'allow', client_chain: 'nl' }] }),
      // A rule-set group's items are paths and expressions, never policy group names.
      row('rule_source_group', { rule_source_group: 'paths', rules: ['strict'] }),
      // Another rule-set group may name it in an expression (rules/config.rs:117 at v0.3.7).
      row('rule_source_group', { rule_source_group: 'more', rules: ['more.srs', { rule_source_group: 'ads' }] }),
      // The 0.3.6 predicate names nothing in 0.3.7.
      row('rule_group', { rule_group: 'old', rules: [{ masks: { rule_group: 'ads' }, action: 'block' }] }),
    ]
    expect(names(usedBy(rows, 'rule_group', 'strict'))).toEqual(['a', 'b'])
    expect(names(usedBy(rows, 'rule_source_group', 'ads'))).toEqual(['strict', 'c', 'more'])
    expect(usedBy(rows, 'rule_group', 'ads')).toEqual([])
    expect(usedBy(rows, 'rule_group', 'none')).toEqual([])
  })

  it('finds a DNS group in a listener DNS, a group member and a bootstrap', () => {
    const rows = [
      row('dns_group', { dns_group: 'cf', dns_servers: 'https://1.1.1.1/dns-query' }),
      row('dns_group', { dns_group: 'all', dns_server: ['cf', 'https://8.8.8.8/dns-query'] }),
      row('dns_group', { dns_group: 'boot', dns_servers: [{ url: 'https://dns.example/dns-query', bootstrap_url: 'cf' }] }),
      row('server', { name: 'a', address: '0.0.0.0:1', protocol: { type: 'socks' }, dns: { servers: 'cf' } }),
      row('tun', { name: 't', device_name: 'tun0', dns: { server: ['https://9.9.9.9/dns-query', 'cf'] } }),
      row('server', { name: 'other', address: '0.0.0.0:2', protocol: { type: 'socks' }, dns: { servers: 'all' } }),
    ]
    expect(names(usedBy(rows, 'dns_group', 'cf'))).toEqual(['all', 'boot', 'a', 't'])
  })

  it('finds a DNS group only the default DNS or a download names', () => {
    const rows = [
      row('dns_group', { dns_group: 'cf', dns_servers: 'https://1.1.1.1/dns-query' }),
      row('global_settings', { global_settings: { default_dns: { servers: ['cf'] } } }),
      row('rule_source_group', { rule_source_group: 'ads', rules: [{ url: 'https://lists.example/ads.srs', download: { client_chain: 'direct', bootstrap_url: 'cf' } }] }),
      row('rule_group', { rule_group: 'strict', rules: [{ masks: { url: 'https://lists.example/x.srs', download: { client_chain: 'direct', bootstrap_url: 'cf' } }, action: 'block' }] }),
      row('global_settings', { global_settings: { max_connections: 5 } }),
    ]
    expect(usedBy(rows, 'dns_group', 'cf').map((r) => r.kind)).toEqual(['global_settings', 'rule_source_group', 'rule_group'])
  })

  it('maps rule groups and rule-set groups by name in one map, leaving disabled panel rows out', () => {
    const rows = [
      row('rule_group', { rule_group: 'a', rules: [] }),
      row('rule_group', { rule_group: 'b', rules: [] }, { enabled: false }),
      row('rule_source_group', { rule_source_group: 's', rules: ['x.srs'] }),
      row('dns_group', { dns_group: 'd', dns_servers: [] }),
    ]
    expect([...ruleGroups(rows).keys()]).toEqual(['a', 's'])
    expect([...dnsGroups(rows).keys()]).toEqual(['d'])
    expect(isSourceRow(row('rule_source_group', { rule_source_group: 's', rules: [{ path: 'x.srs' }] }))).toBe(true)
    expect(isSourceRow(row('rule_group', { rule_group: 'p', rules: [{ path: 'x.srs' }] }))).toBe(false)
  })

  it('sums a group up in one line', () => {
    expect(
      summary({ rule_group: 'p', rules: [{ masks: 'a.com', action: 'allow', client_chain: 'nl' }, { masks: 'b.com', client_chain: ['nl', 'de'] }, { masks: 'c.com', action: 'block' }, { masks: 'd.com' }] }, 'rule_group'),
    ).toBe('4 rules · 2 through nl · 1 blocked')
    expect(summary({ rule_group: 'p', rules: [{ masks: 'a.com', client_chain: 'nl' }, { masks: 'b.com', client_chain: 'de' }] }, 'rule_group')).toBe('2 rules · 2 through exits')
    expect(summary({ rule_source_group: 's', rules: [{ path: 'g.dat', format: 'geosite_dat', code: 'cn' }, { path: 'h.dat', format: 'geosite_dat', code: 'ru' }] }, 'rule_source_group')).toBe('2 files · geosite')
    expect(summary({ rule_source_group: 's', rules: ['a.srs', { rule_source_group: 'other' }] }, 'rule_source_group')).toBe('1 file · 1 expression · srs')
    expect(summary({ rule_source_group: 's', rules: [] }, 'rule_source_group')).toBe('No files yet')
    expect(summary({ rule_group: 'm', rules: ['a.srs', { masks: 'x.com' }] }, 'rule_group')).toBe('1 rule · a file path outside a rule, which shoes refuses')
    expect(summary({ dns_group: 'd', fake_ip: true, dns_servers: ['https://1.1.1.1/dns-query'] }, 'dns_group')).toBe('https://1.1.1.1/dns-query · fake IP')
    expect(summary({ dns_group: 'd', dns_servers: [{ url: 'tls://1.1.1.1' }, 'cf'] }, 'dns_group')).toBe('tls://1.1.1.1 +1')
  })
})
