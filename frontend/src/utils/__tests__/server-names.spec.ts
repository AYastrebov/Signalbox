import { describe, expect, it } from 'vitest'
import { entryPositions, rowKey } from '../../components/listeners/listener-info'
import { clientsOf } from '../../forms/entry-references'
import type { Proxy } from '../../types/api'
import type { EntryRow } from '../../types/hub'
import { serverNames } from '../server-names'
// Written for this: every place a client can sit, each of another protocol than its neighbours, and
// the names shoes (panel-0.3.8-5) gave them in /proxies.
import live from './clients-live.json'

type Obj = Record<string, unknown>

const kindOf = (e: Obj): EntryRow['kind'] => ('client_group' in e ? 'client_group' : 'rule_group' in e ? 'rule_group' : 'protocol' in e ? 'server' : 'unknown')
const rowsOf = (entries: Obj[]): EntryRow[] => entries.map((entry, i) => ({ source: 'panel', index: i, id: i + 1, enabled: true, kind: kindOf(entry), entry }))
const proxiesOf = (types: Record<string, string>) =>
  Object.fromEntries(Object.entries(types).map(([name, type]) => [name, { name, type, udp: true, alive: true, history: [] }])) as Record<string, Proxy>
const socks = (address: string, name?: string) => ({ ...(name ? { name } : {}), address, protocol: { type: 'socks' } })
const exit = (name: string, ...clients: Obj[]) => ({ client_group: name, client_chains: clients.map((c) => ({ chain: [c] })) })

const TYPES: Record<string, string> = { socks: 'Socks5', http: 'HTTP', shadowsocks: 'Shadowsocks', vless: 'VLESS', trojan: 'Trojan', snell: 'Snell', vmess: 'Vmess', anytls: 'AnyTLS', wireguard: 'WireGuard', direct: 'Direct' }

describe('the order shoes counts clients in', () => {
  const rows = rowsOf(live.entries as Obj[])
  const positions = entryPositions(rows)

  it('is the order of clientsOf, wherever a client sits', () => {
    const ours: Record<string, string> = {}
    for (const row of rows) {
      clientsOf(row.entry!).forEach((client, i) => {
        const type = client ? String((client.protocol as Obj).type) : 'direct'
        // A direct client that's written is DIRECT, one shoes adds has a number.
        if (client && type === 'direct') return
        ours[typeof client?.name === 'string' ? client.name : `client-${positions.get(rowKey(row))}-${i + 1}`] = TYPES[type]
      })
    }
    const theirs = Object.fromEntries(Object.entries(live.types).filter(([, type]) => !['LoadBalance', 'Relay', 'Reject'].includes(type)))
    delete theirs.DIRECT
    expect(ours).toEqual(theirs)
  })

  it('gives every one its address', () => {
    const names = serverNames(rows, proxiesOf(live.types))
    expect(names.size).toBe(Object.entries(live.types).filter(([name, type]) => /^client-/.test(name) && type !== 'Direct').length)
    expect(names.get('client-5-8')).toMatch(/^203\.0\.113\.\d+$/)
  })
})

describe('serverNames', () => {
  it('shows the port where two servers share a host, and leaves out two with one address', () => {
    const rows = rowsOf([exit('a', socks('nl.example:1080'), socks('nl.example:1081'), socks('de.example:1080'), socks('[2001:db8::1]:443')), exit('b', socks('se.example:1'), socks('se.example:1'))])
    const types = { 'client-1-1': 'Socks5', 'client-1-2': 'Socks5', 'client-1-3': 'Socks5', 'client-1-4': 'Socks5', 'client-2-1': 'Socks5', 'client-2-2': 'Socks5' }
    expect(Object.fromEntries(serverNames(rows, proxiesOf(types)))).toEqual({
      'client-1-1': 'nl.example:1080',
      'client-1-2': 'nl.example:1081',
      'client-1-3': 'de.example',
      'client-1-4': '[2001:db8::1]',
    })
  })

  it('counts the named ones without renaming them', () => {
    const names = serverNames(rowsOf([exit('a', socks('nl.example:1080', 'nl'), socks('de.example:1080'))]), proxiesOf({ nl: 'Socks5', 'client-1-2': 'Socks5' }))
    expect([...names]).toEqual([['client-1-2', 'de.example']])
  })

  it('names none of an entry that runs otherwise than it is written', () => {
    const rows = rowsOf([exit('a', socks('nl.example:1080'), socks('de.example:1080')), exit('b', socks('se.example:1080'))])
    const names = serverNames(rows, proxiesOf({ 'client-1-1': 'Socks5', 'client-2-1': 'Socks5' }))
    expect([...names]).toEqual([['client-2-1', 'se.example']])
  })

  it('never gives a server the name of an exit', () => {
    const names = serverNames(rowsOf([exit('nl', socks('nl:1080'))]), proxiesOf({ nl: 'LoadBalance', 'client-1-1': 'Socks5' }))
    expect([...names]).toEqual([['client-1-1', 'nl:1080']])
  })
})
