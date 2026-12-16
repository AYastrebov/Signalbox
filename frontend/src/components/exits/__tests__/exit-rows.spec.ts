import { describe, expect, it } from 'vitest'
import type { GroupProxy, Proxy } from '../../../types/api'
import type { EntryRow } from '../../../types/hub'
import { exitRows, looseServers } from '../exit-rows'

type Obj = Record<string, unknown>
const leaf = (name: string, type = 'VLESS'): Proxy => ({ name, type, udp: true, alive: true, history: [] })
const group = (name: string, type: GroupProxy['type'], all: string[]): GroupProxy => ({ name, type, all, udp: true, alive: true, history: [] })
const list = (...p: Proxy[]) => Object.fromEntries(p.map((x) => [x.name, x]))
let id = 0
const row = (kind: string, entry: Obj, over: Partial<EntryRow> = {}) => ({ source: 'panel', id: ++id, index: id, kind, name: null, enabled: true, entry, ...over }) as EntryRow
const socks = (name?: string): Obj => ({ ...(name ? { name } : {}), address: '203.0.113.7:1080', protocol: { type: 'socks' } })
const chains = (...m: unknown[]) => m.map((x) => ({ chain: Array.isArray(x) ? x : [x] }))

describe('exitRows', () => {
  it('makes an exit of one server that server, with the controller’s name for it', () => {
    const [e] = exitRows([row('client_group', { client_group: 'nl', client_chains: chains(socks('nl-1')) })], list(group('nl', 'LoadBalance', ['nl-1']), leaf('nl-1', 'Socks5')))
    expect(e).toMatchObject({ name: 'nl', type: 'round-robin', server: { control: 'nl-1', name: 'nl-1', what: 'SOCKS5', address: '203.0.113.7:1080' } })
    expect(e.live?.name).toBe('nl')
  })

  it('tells what an unnamed member is by its position', () => {
    const rows = [row('client_group', { client_group: 'asia', client_chains: chains(socks('jp'), socks()) })]
    const [e] = exitRows(rows, list(group('asia', 'LoadBalance', ['jp', 'client-1-2']), leaf('jp'), leaf('client-1-2')))
    expect(e.server).toBeNull()
    expect(e.members.map((m) => [m.control, m.name, m.what])).toEqual([['jp', 'jp', 'SOCKS5'], ['client-1-2', null, 'SOCKS5']])
  })

  it('shows a chain with its hops, a pool among them, and another exit as that exit', () => {
    const rows = [
      row('client_group', { client_group: 'nl', client_chains: chains(socks('nl-1')) }),
      row('client_group', { client_group: 'pick', type: 'selector', client_chains: [{ name: 'via', chain: ['nl', { pool: ['nl', 'direct'] }] }, { chain: ['nl'] }, { chain: ['direct'] }] }),
    ]
    const [, pick] = exitRows(rows, null)
    expect(pick.members).toMatchObject([
      { name: 'via', hops: ['nl', 'nl | DIRECT'], exit: null, control: null },
      { name: 'nl', hops: [], exit: 'nl' },
      { name: 'DIRECT', exit: null },
    ])
  })

  it('keeps a group of one direct or one other exit a group', () => {
    const rows = [row('client_group', { client_group: 'a', client_chains: chains('direct') }), row('client_group', { client_group: 'b', client_chains: chains('a') }), row('client_group', { client_group: 'c', type: 'url-test', client_chains: chains(socks()) })]
    expect(exitRows(rows, null).map((e) => e.server)).toEqual([null, null, null])
  })

  it('has no live part for a disabled exit, even where shoes still runs one of that name', () => {
    const rows = [row('client_group', { client_group: 'nl', client_chains: chains(socks('nl-1')) }, { enabled: false })]
    const out = exitRows(rows, list(group('nl', 'LoadBalance', ['nl-1']), leaf('nl-1')))
    expect(out.map((e) => [!!e.row, !!e.live])).toEqual([[true, false], [false, true]])
  })

  it('lists what only the controller has after the config’s, and that alone in direct mode', () => {
    const live = list(leaf('x'), group('extra', 'URLTest', ['x']), group('nl', 'LoadBalance', ['x']))
    const rows = [row('client_group', { client_group: 'nl', client_chains: chains(socks('x')) })]
    expect(exitRows(rows, live).map((e) => e.key)).toEqual([`panel:${rows[0].id}`, 'live:extra'])
    expect(exitRows(null, live)).toMatchObject([
      { key: 'live:extra', type: 'url-test', server: null, members: [{ control: 'x', name: 'x', what: 'VLESS' }] },
      { key: 'live:nl', server: { control: 'x' } },
    ])
  })

  it('shows the running members by their names while the counts differ', () => {
    const rows = [row('client_group', { client_group: 'g', client_chains: chains(socks('a'), socks('b')) })]
    const [e] = exitRows(rows, list(group('g', 'LoadBalance', ['a', 'b', 'c']), leaf('a'), leaf('b'), leaf('c')))
    expect(e.members.map((m) => [m.control, m.what])).toEqual([['a', 'VLESS'], ['b', 'VLESS'], ['c', 'VLESS']])
  })
})

describe('looseServers', () => {
  const rule = (client: unknown) => ({ masks: '0.0.0.0/0', action: 'allow', client_chain: client })
  const rows = () => [row('client_group', { client_group: 'nl', client_chains: chains(socks('nl-1')) }), row('server', { name: 'edge', address: '0.0.0.0:1', rules: [rule(socks('hop'))] }), row('server', { name: 'two', address: '0.0.0.0:2', rules: [rule(socks())] })]

  it('finds the servers no exit holds, with the entry they are written in', () => {
    const r = rows()
    // The group stands first, then the listeners: `two` is entry 3.
    const live = list(leaf('DIRECT', 'Direct'), { name: 'REJECT', type: 'Reject', udp: false, alive: true, history: [] } as Proxy, leaf('nl-1'), group('nl', 'LoadBalance', ['nl-1']), leaf('hop', 'Socks5'), leaf('client-3-1', 'Socks5'), leaf('client-4-1', 'Direct'))
    const out = looseServers(r, live)
    expect(out.map((s) => [s.control, s.what, s.address, s.owner?.id])).toEqual([['hop', 'SOCKS5', '203.0.113.7:1080', r[1].id], ['client-3-1', 'Socks5', '', r[2].id]])
  })

  it('leaves out a chain’s hops and a pool’s', () => {
    const relay = { name: 'via', type: 'Relay', all: ['a', 'pool[b | c]'], udp: true, alive: true, history: [] } as Proxy
    expect(looseServers(null, list(leaf('a'), leaf('b'), leaf('c'), leaf('d'), relay)).map((s) => [s.control, s.owner])).toEqual([['d', null]])
    expect(looseServers(null, null)).toEqual([])
  })
})
