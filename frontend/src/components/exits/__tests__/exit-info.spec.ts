import { describe, expect, it } from 'vitest'
import type { EntryRow } from '../../../types/hub'
import { clientGroups, inSelector, memberLine, membersOf, oneServerExit, usedBy } from '../exit-info'

const row = (source: EntryRow['source'], index: number, kind: string, entry: Record<string, unknown>, extra: Partial<EntryRow> = {}): EntryRow => ({ source, index, kind, entry, ...extra })

describe('exit-info', () => {
  it('writes a member line innermost first, and a group by its name', () => {
    const client = { name: 'nl', address: '203.0.113.7:443', protocol: { type: 'reality', protocol: { type: 'vless' } } }
    expect(memberLine(client)).toBe('nl · VLESS · Reality · 203.0.113.7:443')
    expect(memberLine({ address: 'h:443', protocol: { type: 'tls', vision: true, protocol: { type: 'vless' } } })).toBe('VLESS · TLS · Vision · h:443')
    expect(memberLine('auto')).toBe('auto')
  })

  it('reads members through the wrapper, a chain as its hops in order, a pool and a name as written', () => {
    const lines = (entry: Record<string, unknown>) => membersOf(entry).map(memberLine)
    expect(lines({ client_group: 'g', client_chains: [{ chain: ['nl'] }, { chain: [{ name: 's', address: 'h:1', protocol: { type: 'socks' } }] }] })).toEqual(['nl', 's · SOCKS5 · h:1'])
    expect(lines({ client_group: 'g', client_chains: ['nl', 'de'] })).toEqual(['nl → de'])
    expect(lines({ client_group: 'g', client_chains: [{ name: 'via', chain: ['nl', { pool: ['de', 'fr'] }] }] })).toEqual(['via: nl → de | fr'])
    expect(lines({ client_group: 'g', client_proxies: ['nl', 'de'] })).toEqual(['nl', 'de'])
  })

  it('names the one server after its group', () => {
    expect(oneServerExit('nl', { address: 'h:1', protocol: { type: 'socks' } })).toEqual({ client_group: 'nl', client_chains: [{ chain: [{ name: 'nl-1', address: 'h:1', protocol: { type: 'socks' } }] }] })
  })

  it('maps every rendered group by name, a disabled panel row left out', () => {
    const rows = [
      row('main', 0, 'client_group', { client_group: 'a', client_proxies: ['direct'] }),
      row('panel', 0, 'client_group', { client_group: 'b', client_proxies: ['direct'] }, { id: 1, enabled: false }),
      row('custom', 0, 'client_group', { client_group: 'c', client_proxies: ['a'] }),
    ]
    expect([...clientGroups(rows).keys()]).toEqual(['a', 'c'])
  })

  it('finds the entries that use a group, from every source, not the group itself', () => {
    const rows = [
      row('main', 0, 'server', { name: 'edge', address: '0.0.0.0:1', protocol: { type: 'socks' }, rules: [{ masks: '0.0.0.0/0', action: 'allow', client_chain: 'nl' }] }),
      row('panel', 0, 'client_group', { client_group: 'nl', client_proxies: ['direct'] }, { id: 1 }),
      row('custom', 0, 'client_group', { client_group: 'auto', client_proxies: ['nl', 'direct'] }),
      row('custom', 1, 'client_group', { client_group: 'other', client_proxies: ['direct'] }),
    ]
    expect(usedBy(rows, 'nl').map((r) => r.entry?.name ?? r.entry?.client_group)).toEqual(['edge', 'auto'])
  })

  it('knows a selector or a selector member', () => {
    const groups = new Map([['sel', { client_group: 'sel', type: 'selector', client_chains: [{ chain: ['nl'] }] }]])
    expect(inSelector(groups, 'nl', { client_group: 'nl' })).toBe(true)
    expect(inSelector(groups, 'de', { client_group: 'de' })).toBe(false)
    expect(inSelector(new Map(), 'sel', { client_group: 'sel', type: 'selector' })).toBe(true)
  })
})
