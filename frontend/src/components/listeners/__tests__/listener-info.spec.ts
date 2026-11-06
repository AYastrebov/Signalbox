import { describe, expect, it } from 'vitest'
import type { EntryRow } from '../../../types/hub'
import { namesInUse } from '../listener-info'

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
