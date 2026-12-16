import { describe, expect, it } from 'vitest'
import type { EntryRow } from '../../../types/hub'
import { canSetReloadGrace, controlNames, entryRanges, layers, mayBeSelfSigned, namesInUse, networksInUse, useLabel } from '../listener-info'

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

// Measured with shoes panel-0.3.8-5, which sorts the file before it counts (config/pem.rs).
describe('controlNames', () => {
  const socks = (port: number) => ({ address: `127.0.0.1:${port}`, protocol: { type: 'socks' } })
  const api = { source: 'main', index: 0, kind: 'unknown', entry: { clash_api_address: '127.0.0.1:19090' } } as EntryRow
  const group = (index: number) => row(index, 'client_group', { client_group: `g${index}`, client_chains: [{ chain: ['direct'] }] })

  it('counts the listeners after every client group, wherever the groups stand', () => {
    expect([...controlNames([api, row(0, 'server', socks(1)), group(1)])]).toEqual([['custom:0', 'inbound-3']])
    expect([...controlNames([api, group(0), row(1, 'server', socks(1))])]).toEqual([['custom:1', 'inbound-3']])
  })

  it('counts each certificate path no PEM holds once, before everything else', () => {
    const tls = (port: number) => ({ address: `127.0.0.1:${port}`, protocol: { type: 'tls', default_tls_target: { cert: '/tls/cert.pem', key: '/tls/key.pem', protocol: { type: 'socks' } } } })
    expect([...controlNames([api, row(0, 'server', socks(1)), group(1), row(2, 'server', tls(2)), row(3, 'server', tls(3))]).values()]).toEqual(['inbound-5', 'inbound-6', 'inbound-7'])
    const pem = row(4, 'pem', { pem: 'site', path: '/tls/cert.pem' })
    expect([...controlNames([api, row(2, 'server', tls(2)), pem]).values()]).toEqual(['inbound-4'])
  })
})

describe('a listener whose users have copies of it', () => {
  it('takes their places, after the panel’s rows', () => {
    const socks = (port: number) => ({ address: `0.0.0.0:${port}`, protocol: { type: 'socks' } })
    const panel = (id: number, more = {}) => ({ source: 'panel', index: id - 1, kind: 'server', id, enabled: true, entry: socks(id), ...more }) as EntryRow
    const shared = panel(1, { users: 2, user_ports: { first: 20000, last: 20009 } })
    const rows = [shared, panel(2), row(0, 'server', socks(3))]
    expect([...controlNames(rows)]).toEqual([
      ['panel:1', 'listener-1'],
      ['panel:2', 'inbound-1'],
      ['custom:0', 'inbound-4'],
    ])
    expect(entryRanges(shared)).toEqual([[1, 1], [20000, 20009]])
  })
})

describe('a listener whose users have a path each', () => {
  it('runs in its place once there is someone', () => {
    const ws = { address: '0.0.0.0:443', protocol: { type: 'websocket', targets: [{ protocol: { type: 'vless' } }] } }
    const panel = (id: number, more = {}) => ({ source: 'panel', index: id - 1, kind: 'server', id, enabled: true, entry: ws, ...more }) as EntryRow
    const positions = (users: number) => {
      const rows = [panel(1, { users }), panel(2), row(0, 'server', ws)]
      return [...controlNames(rows).values()]
    }
    expect(positions(2)).toEqual(['listener-1', 'inbound-2', 'inbound-3'])
    expect(positions(0)).toEqual(['listener-1', 'inbound-1', 'inbound-2'])
  })
})

describe('canSetReloadGrace', () => {
  const settings = (source: string, entry: Record<string, unknown>, enabled = true) => ({ source, index: 0, kind: 'global_settings', enabled, entry }) as EntryRow

  it('is when nobody set it, where the hub can', () => {
    expect(canSetReloadGrace([])).toBe(true)
    expect(canSetReloadGrace([settings('panel', { global_settings: { udp_timeout_secs: 5 } })])).toBe(true)
    expect(canSetReloadGrace([settings('panel', { global_settings: { reload_grace_secs: 60 } })])).toBe(false)
    expect(canSetReloadGrace([settings('panel', { global_settings: { reload_grace_secs: 60 } }, false)])).toBe(true)
    expect(canSetReloadGrace([settings('custom', { global_settings: {} })])).toBe(false)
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

// spec 29: when the Share dialog offers "The certificate is self-signed".
describe('mayBeSelfSigned', () => {
  const panel = (kind: EntryRow['kind'], entry: Record<string, unknown>, i = 0): EntryRow => ({ source: 'panel', id: i + 1, index: i, kind, enabled: true, note: '', entry }) as EntryRow
  const acme = panel('certificate_source', { certificate_source: 'le', type: 'acme', domains: ['a.example'] })
  const files = panel('certificate_source', { certificate_source: 'disk', type: 'files', cert: 'c', key: 'k' })
  const tls = (target: Record<string, unknown>) => ({ address: '0.0.0.0:443', protocol: { type: 'tls', tls_targets: { 'a.example': { ...target, protocol: { type: 'trojan', password: 'p' } } } } })

  it('is for a listener with a certificate of its own that no ACME source issued', () => {
    expect(mayBeSelfSigned(tls({ cert: 'c', key: 'k' }), [acme])).toBe(true)
    expect(mayBeSelfSigned(tls({ certificate_source: 'disk' }), [acme, files])).toBe(true)
    expect(mayBeSelfSigned(tls({ certificate_source: 'le' }), [acme, files])).toBe(false)
    expect(mayBeSelfSigned({ address: '0.0.0.0:443', protocol: { type: 'hysteria2', password: 'p' }, quic_settings: { cert: 'c', key: 'k' } }, [acme])).toBe(true)
    expect(mayBeSelfSigned({ address: '0.0.0.0:443', protocol: { type: 'tuic', uuid: 'u', password: 'p' }, quic_settings: { certificate_source: 'le' } }, [acme])).toBe(false)
  })

  it('is not for Reality or a listener without TLS', () => {
    const reality = { address: '0.0.0.0:443', protocol: { type: 'tls', reality_targets: { 'www.example.com': { private_key: 'k', protocol: { type: 'vless', user_id: 'u' } } } } }
    expect(mayBeSelfSigned(reality, [])).toBe(false)
    expect(mayBeSelfSigned({ address: '0.0.0.0:1080', protocol: { type: 'socks' } }, [])).toBe(false)
    expect(mayBeSelfSigned(null, [])).toBe(false)
  })
})

describe('AmneziaWG listeners', () => {
  const wg = (extra: Record<string, unknown> = {}) => ({ address: '0.0.0.0:51820', protocol: { type: 'wireguard', addresses: ['10.77.0.1/24', 'fd00::1/64'], peers: [], ...extra } })

  it('are named AmneziaWG once the block asks for anything', () => {
    expect(layers(wg())).toBe('WireGuard')
    expect(layers(wg({ amnezia: {} }))).toBe('WireGuard')
    expect(layers(wg({ amnezia: { jc: 4 } }))).toBe('AmneziaWG')
  })

  it("have tunnel networks of their own, as a TUN's is", () => {
    expect(networksInUse([row(0, 'server', wg()), row(1, 'tun', { device_name: 'tun0', address: '10.8.0.1' }), row(2, 'server', { address: '0.0.0.0:1080', protocol: { type: 'socks' } })])).toEqual([
      '10.77.0.1/24',
      'fd00::1/64',
      '10.8.0.1/24',
    ])
  })
})
