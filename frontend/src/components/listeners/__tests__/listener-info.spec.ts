import { describe, expect, it } from 'vitest'
import type { EntryRow } from '../../../types/hub'
import { namesInUse, useLabel } from '../listener-info'

const row = (index: number, kind: string, entry: Record<string, unknown>): EntryRow => ({ source: 'custom', index, kind, entry }) as EntryRow

describe('namesInUse', () => {
  it("holds servers', TUNs', groups' and inline clients' names, but not the row being edited", () => {
    const rows = [
      row(0, 'server', { name: 'edge', address: '0.0.0.0:1080', protocol: { type: 'socks' } }),
      row(1, 'tun', { name: 'tun-a', device_name: 'tun0' }),
      row(2, 'client_group', { client_group: 'nl', client_proxies: [{ name: 'nl-1', address: '203.0.113.7:443', protocol: { type: 'socks' } }, 'direct'] }),
    ]
    expect(namesInUse(rows).sort()).toEqual(['edge', 'nl', 'nl-1', 'tun-a'])
    expect(namesInUse(rows, 'custom:2').sort()).toEqual(['edge', 'tun-a'])
  })
})

describe('useLabel', () => {
  const row = (kind: EntryRow['kind'], entry: Record<string, unknown>, index = 0): EntryRow => ({ source: 'panel', id: index + 1, index, kind, enabled: true, note: '', entry }) as EntryRow

  it("names an entry by its own name, an unnamed listener by where it listens and its protocol, never inbound-N", () => {
    expect(useLabel(row('server', { name: 'edge', address: '0.0.0.0:443', protocol: { type: 'socks' } }))).toBe('edge')
    const trojan = { address: '0.0.0.0:443', protocol: { type: 'tls', tls_targets: { 'a.example': { cert: 'c', key: 'k', protocol: { type: 'trojan', password: 'p' } } } } }
    expect(useLabel(row('server', trojan, 18))).toBe('0.0.0.0:443 · Trojan · TLS')
    expect(useLabel(row('server', { address: '[::]:1080', protocol: { type: 'socks' } }))).toBe('[::]:1080 · SOCKS5')
    expect(useLabel(row('tun', { device_name: 'tun0', address: '10.8.0.1/24' }))).toBe('tun0')
    expect(useLabel(row('tun', { address: '10.8.0.1/24' }))).toBe('10.8.0.1/24')
    expect(useLabel(row('client_group', { client_group: 'nl', client_proxies: ['direct'] }))).toBe('nl')
    expect(useLabel(row('rule_group', { rule_group: 'ads', rules: [] }))).toBe('ads')
    expect(useLabel(row('server', {}, 4))).toBe('#5')
  })
})
