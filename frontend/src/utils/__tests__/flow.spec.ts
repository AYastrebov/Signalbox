import { describe, expect, it } from 'vitest'
import { buildFlow, pathOf, rankNodes, relayOf, relaysOf, topDestinations, REJECT } from '../flow'
import { layoutFlow, DEFAULT_LAYOUT } from '../flowLayout'
import type { Rate } from '../rates'
import { conn } from './fixtures'

const rate = (down: number, up = 0): Rate => ({ downRate: down, upRate: up })

const viaGroup = conn({ id: 'g1', chains: ['hk-reality', 'asia', 'proxy'], upload: 10, download: 90, metadata: { inboundName: 'reality', type: 'VLESS' } })
const viaGroup2 = conn({ id: 'g2', chains: ['jp-tuic', 'proxy'], upload: 0, download: 50, metadata: { inboundName: 'hy2', type: 'hysteria2' } })
const direct = conn({ id: 'd1', chains: ['DIRECT'], upload: 5, download: 5, metadata: { inboundName: 'reality', type: 'VLESS', host: 'example.com' } })
const rejected = conn({ id: 'r1', chains: [REJECT], metadata: { inboundName: 'hy2', type: 'hysteria2' } })
const unrouted = conn({ id: 'u1', chains: [] })
const rates = new Map<string, Rate>([
  ['g1', rate(1000, 100)],
  ['g2', rate(500)],
  ['d1', rate(10)],
  ['r1', { downRate: null, upRate: null }],
])

describe('pathOf', () => {
  it('uses the outermost group and the exit, and skips unrouted connections', () => {
    expect(pathOf(viaGroup)).toEqual({ listener: 'reality', group: 'proxy', exit: 'hk-reality' })
    expect(pathOf(direct)).toEqual({ listener: 'reality', group: null, exit: 'DIRECT' })
    expect(pathOf(unrouted)).toBeNull()
  })
})

describe('buildFlow', () => {
  const g = buildFlow([viaGroup, viaGroup2, direct, rejected, unrouted], rates, ['reality', 'hy2', 'ss-legacy'])

  it('aggregates rate, count and bytes per node', () => {
    const reality = g.listeners.find((n) => n.name === 'reality')!
    expect(reality).toMatchObject({ rate: 1110, count: 2, bytes: 110, protocol: 'VLESS', idle: false })
    expect(g.groups.map((n) => [n.name, n.count, n.rate])).toEqual([['proxy', 2, 1600]])
  })

  it('aggregates paths by (listener, group, exit)', () => {
    expect(g.paths.map((p) => [p.listener, p.group, p.exit, p.count])).toEqual([
      ['reality', 'proxy', 'hk-reality', 1],
      ['hy2', 'proxy', 'jp-tuic', 1],
      ['reality', null, 'DIRECT', 1],
      ['hy2', null, REJECT, 1],
    ])
  })

  it('marks REJECT, counts unknown rates as zero, and adds idle listeners', () => {
    const reject = g.exits.find((n) => n.name === REJECT)!
    expect(reject).toMatchObject({ reject: true, rate: 0, count: 1 })
    expect(g.listeners.find((n) => n.name === 'ss-legacy')).toMatchObject({ idle: true, count: 0 })
  })

  it('ranks busy nodes first, REJECT and idle last', () => {
    expect(rankNodes(g.exits, 'rate').map((n) => n.name)).toEqual(['hk-reality', 'jp-tuic', 'DIRECT', REJECT])
    expect(rankNodes(g.listeners, 'count').map((n) => n.name)).toEqual(['hy2', 'reality', 'ss-legacy'])
  })
})

describe('layoutFlow', () => {
  const g = buildFlow([viaGroup, viaGroup2, direct], rates, ['reality', 'hy2', 'ss-legacy'])

  it('is deterministic', () => {
    const a = layoutFlow(g, 'rate')
    const b = layoutFlow(buildFlow([direct, viaGroup2, viaGroup], rates, ['ss-legacy', 'hy2', 'reality']), 'rate')
    expect(b.bands.map((x) => [x.path.key, x.d])).toEqual(a.bands.map((x) => [x.path.key, x.d]))
    expect([...b.nodes.values()].map((n) => [n.node.id, n.y, n.h])).toEqual(
      [...a.nodes.values()].map((n) => [n.node.id, n.y, n.h]),
    )
  })

  it('places three columns, sizes bands by the metric and draws idle nodes empty', () => {
    const l = layoutFlow(g, 'rate')
    expect(l.columns).toHaveLength(3)
    expect(l.columns.map((c) => c[0].x)).toEqual([
      DEFAULT_LAYOUT.labelWidth,
      (DEFAULT_LAYOUT.width - DEFAULT_LAYOUT.nodeWidth) / 2,
      DEFAULT_LAYOUT.width - DEFAULT_LAYOUT.labelWidth - DEFAULT_LAYOUT.nodeWidth,
    ])
    const band = (key: string) => l.bands.find((b) => b.path.key.startsWith(key))!
    // reality→proxy→hk-reality carries 1100 B/s, hy2→proxy→jp-tuic 500: about 2.2× thicker.
    expect(band('reality\u0000proxy').thickness / band('hy2\u0000proxy').thickness).toBeCloseTo(2.2, 5)
    // Direct paths skip the middle column: one segment.
    expect(band('reality\u0000\u0000DIRECT').d.match(/M/g)).toHaveLength(1)
    expect(band('reality\u0000proxy').d.match(/M/g)).toHaveLength(2)
    const idle = l.nodes.get('listener:ss-legacy')!
    expect(idle.h).toBe(DEFAULT_LAYOUT.minNode)
    expect(l.bands.some((b) => b.through.includes('listener:ss-legacy'))).toBe(false)
  })

  it('drops the group column when no path has a group', () => {
    const l = layoutFlow(buildFlow([direct], rates), 'count')
    expect(l.columns).toHaveLength(2)
  })

  it('draws hairlines on an all-zero frame instead of nothing', () => {
    const l = layoutFlow(buildFlow([viaGroup, direct], new Map()), 'rate')
    expect(l.bands.map((b) => b.thickness)).toEqual([DEFAULT_LAYOUT.hairline, DEFAULT_LAYOUT.hairline])
  })

  it('keeps bands inside their nodes', () => {
    const l = layoutFlow(g, 'count')
    for (const band of l.bands) {
      const nums = band.d.match(/-?\d+(\.\d+)?/g)!.map(Number)
      const ys = nums.filter((_, i) => i % 2 === 1)
      expect(Math.min(...ys)).toBeGreaterThanOrEqual(0)
      expect(Math.max(...ys)).toBeLessThanOrEqual(l.height)
    }
  })
})

describe('topDestinations', () => {
  it('picks the exit by current rate, not by lifetime bytes', () => {
    const idleBig = conn({ id: 'big', chains: ['old-exit'], download: 2 ** 40, metadata: { host: 'h.example' } })
    const busy = conn({ id: 'busy', chains: ['new-exit'], download: 10, metadata: { host: 'h.example' } })
    const r = new Map<string, Rate>([
      ['big', rate(0)],
      ['busy', rate(100)],
    ])
    expect(topDestinations([idleBig, busy], r)[0].exit).toBe('new-exit')
    // With no rate anywhere, bytes break the tie.
    expect(topDestinations([idleBig, busy], new Map())[0].exit).toBe('old-exit')
    // An exit that only idles while another moves isn't counted.
    expect(topDestinations([idleBig, busy], r)[0].others).toBe(0)
    expect(topDestinations([idleBig, busy], new Map([...r, ['big', rate(1)]]))[0].others).toBe(1)
  })

  it('ranks hosts by rate with their main exit', () => {
    const top = topDestinations([viaGroup, viaGroup2, direct], rates, 1)
    expect(top.map((d) => [d.host, d.exit, d.count])).toEqual([['chat.openai.com', 'hk-reality', 2]])
    expect(topDestinations([direct, viaGroup], rates)[1]).toMatchObject({ host: 'example.com', exit: 'DIRECT' })
  })
})

describe('trafficStats', async () => {
  const { trafficStats } = await import('../trafficStats')
  it('computes peak, mean and latest per direction', () => {
    const f = (down: number, up: number) => ({ down, up, downTotal: 0, upTotal: 0 })
    expect(trafficStats([f(10, 1), f(30, 3), f(20, 2)])).toEqual({
      down: { peak: 30, avg: 20, now: 20 },
      up: { peak: 3, avg: 2, now: 2 },
    })
    expect(trafficStats([]).down).toEqual({ peak: 0, avg: 0, now: 0 })
  })
})

// spec 28 B9: a group's chain member is a Relay node in /proxies, and a
// connection through it lists the hops, never the Relay's name.
describe('relays in the flow', () => {
  // As shoes 0.3.7 reports a selector `picker` on the Relay `via-hops`
  // (h1 → h2): each hop group followed, exit first, by the client it picked.
  const proxies = {
    picker: { type: 'Selector', all: ['via-hops', 'h1'] },
    'via-hops': { type: 'Relay', all: ['h1', 'h2'] },
    'via-three': { type: 'Relay', all: ['h1', 'h2', 'h3'] },
    lonely: { type: 'Relay', all: ['h1', 'h2'] },
    h1: { type: 'LoadBalance', all: ['client-2-1'] },
    h2: { type: 'LoadBalance', all: ['client-3-1'] },
    other: { type: 'Selector', all: ['via-three'] },
    'client-2-1': { type: 'Socks5' },
  }
  const relays = relaysOf(proxies)
  const chained = ['client-3-1', 'h2', 'client-2-1', 'h1', 'picker']

  it('reads the Relay nodes with the groups that hold them', () => {
    expect(relays).toEqual([
      { name: 'via-hops', hops: ['h1', 'h2'], groups: ['picker'] },
      { name: 'via-three', hops: ['h1', 'h2', 'h3'], groups: ['other'] },
      { name: 'lonely', hops: ['h1', 'h2'], groups: [] },
    ])
  })

  it('finds the chain a connection followed: its hops in order, under a group that has it', () => {
    expect(relayOf(chained, relays)?.name).toBe('via-hops')
    // The group's plain member, one hop: not the chain.
    expect(relayOf(['client-2-1', 'h1', 'picker'], relays)).toBeNull()
    // The hops in another order, or under a group that doesn't hold the chain.
    expect(relayOf(['client-2-1', 'h1', 'client-3-1', 'h2', 'picker'], relays)).toBeNull()
    expect(relayOf(['client-3-1', 'h2', 'client-2-1', 'h1', 'elsewhere'], relays)).toBeNull()
    expect(relayOf(['DIRECT'], relays)).toBeNull()
    expect(relayOf(chained, [])).toBeNull()
  })

  it('prefers the chain with the most hops', () => {
    const both = relaysOf({ ...proxies, picker: { type: 'Selector', all: ['via-hops', 'via-three'] } })
    expect(relayOf(['c', 'h3', 'client-3-1', 'h2', 'client-2-1', 'h1', 'picker'], both)?.name).toBe('via-three')
  })

  it('ends the path at the chain, with its hops and a filter that finds its connections', () => {
    const a = conn({ id: 'a', chains: chained, upload: 1, download: 2, metadata: { inboundName: 'socks', type: 'Socks5' } })
    const b = conn({ id: 'b', chains: ['client-2-1', 'h1', 'picker'], metadata: { inboundName: 'socks', type: 'Socks5' } })
    const g = buildFlow([a, b], new Map(), [], relays)
    expect(g.exits.map((n) => [n.name, n.count, n.hops, n.filter])).toEqual([
      ['via-hops', 1, ['h1', 'h2'], { group: 'h1', exit: 'client-3-1' }],
      ['client-2-1', 1, undefined, undefined],
    ])
    expect(g.paths.map((p) => [p.group, p.exit])).toEqual([
      ['picker', 'via-hops'],
      ['picker', 'client-2-1'],
    ])
    // Without the list (a failed /proxies), the chain shows by its last hop, as before.
    expect(buildFlow([a], new Map()).exits.map((n) => n.name)).toEqual(['client-3-1'])
  })

  it('drops the exit from the filter when the last hop picked different clients', () => {
    const a = conn({ id: 'a', chains: chained })
    const b = conn({ id: 'b', chains: ['client-3-2', 'h2', 'client-2-1', 'h1', 'picker'] })
    expect(buildFlow([a, b], new Map(), [], relays).exits[0].filter).toEqual({ group: 'h1' })
  })
})
