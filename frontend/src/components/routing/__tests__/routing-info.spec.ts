import { describe, expect, it } from 'vitest'
import type { EntryRow } from '../../../types/hub'
import { dnsGroups, isSourceRow, ruleGroups, summary, usedBy } from '../routing-info'

type Obj = Record<string, unknown>
let n = 0
const row = (kind: string, entry: Obj, extra: Partial<EntryRow> = {}): EntryRow => ({ source: 'panel', id: ++n, index: n, kind, entry, ...extra }) as EntryRow
const names = (rows: EntryRow[]) => rows.map((r) => (r.entry?.name ?? r.entry?.rule_group ?? r.entry?.dns_group) as string)

describe('routing-info', () => {
  it('finds a rule group in rules, override_rules and masks, by shape', () => {
    const rows = [
      row('rule_group', { rule_group: 'ads', rules: ['ads.srs'] }),
      row('rule_group', { rule_group: 'strict', rules: [{ masks: [{ rule_group: 'ads' }, 'x.com'], action: 'block' }] }),
      row('server', { name: 'a', address: '0.0.0.0:1', protocol: { type: 'socks' }, rules: 'strict' }),
      row('server', { name: 'b', address: '0.0.0.0:2', protocol: { type: 'tls', tls_targets: { 'x.com': { override_rule: ['strict'] } } } }),
      row('tun', { name: 'c', device_name: 'tun0', rules: [{ masks: { rule_group: 'ads' }, action: 'allow', client_chain: 'nl' }] }),
      // A source group's items are paths, never names.
      row('rule_group', { rule_group: 'paths', rules: ['strict'] }),
    ]
    expect(names(usedBy(rows, 'rule_group', 'strict'))).toEqual(['a', 'b'])
    expect(names(usedBy(rows, 'rule_group', 'ads'))).toEqual(['strict', 'c'])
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

  it('maps groups by name, leaving disabled panel rows out', () => {
    const rows = [row('rule_group', { rule_group: 'a', rules: [] }), row('rule_group', { rule_group: 'b', rules: [] }, { enabled: false }), row('dns_group', { dns_group: 'd', dns_servers: [] })]
    expect([...ruleGroups(rows).keys()]).toEqual(['a'])
    expect([...dnsGroups(rows).keys()]).toEqual(['d'])
    expect(isSourceRow(row('rule_group', { rule_group: 's', rules: [{ path: 'x.srs' }] }))).toBe(true)
    expect(isSourceRow(row('rule_group', { rule_group: 'p', rules: [{ masks: 'x.com' }] }))).toBe(false)
  })

  it('sums a group up in one line', () => {
    expect(
      summary({ rule_group: 'p', rules: [{ masks: 'a.com', action: 'allow', client_chain: 'nl' }, { masks: 'b.com', client_chain: ['nl', 'de'] }, { masks: 'c.com', action: 'block' }, { masks: 'd.com' }] }, 'rule_group'),
    ).toBe('4 rules · 2 through nl · 1 blocked')
    expect(summary({ rule_group: 'p', rules: [{ masks: 'a.com', client_chain: 'nl' }, { masks: 'b.com', client_chain: 'de' }] }, 'rule_group')).toBe('2 rules · 2 through exits')
    expect(summary({ rule_group: 's', rules: [{ path: 'g.dat', format: 'geosite_dat', code: 'cn' }, { path: 'h.dat', format: 'geosite_dat', code: 'ru' }] }, 'rule_group')).toBe('2 files · geosite')
    expect(summary({ rule_group: 'm', rules: ['a.srs', { masks: 'x.com' }] }, 'rule_group')).toBe('Mixes rules and files, which shoes refuses')
    expect(summary({ dns_group: 'd', fake_ip: true, dns_servers: ['https://1.1.1.1/dns-query'] }, 'dns_group')).toBe('https://1.1.1.1/dns-query · fake IP')
    expect(summary({ dns_group: 'd', dns_servers: [{ url: 'tls://1.1.1.1' }, 'cf'] }, 'dns_group')).toBe('tls://1.1.1.1 +1')
  })
})
