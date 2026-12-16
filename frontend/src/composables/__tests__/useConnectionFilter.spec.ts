import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h, shallowRef } from 'vue'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import {
  parseFilter,
  filterToQuery,
  matches,
  sortConnections,
  facets,
  useConnectionFilter,
  DEFAULT_FILTER,
} from '../useConnectionFilter'
import type { Rate } from '../../utils/rates'
import type { Connection } from '../../types/api'
import { conn } from '../../utils/__tests__/fixtures'

enableAutoUnmount(afterEach)

const a = conn({ id: 'a', download: 300, start: '2026-11-04T12:00:00Z', metadata: { host: 'alpha.example', inboundName: 'reality' } })
const b = conn({
  id: 'b',
  download: 100,
  start: '2026-11-04T12:00:05Z',
  chains: ['DIRECT'],
  rulePayload: 'hy2 (root): match all',
  metadata: { host: '', destinationIP: '1.1.1.1', destinationPort: '53', network: 'udp', inboundName: 'hy2', type: 'hysteria2' },
})
const c = conn({ id: 'c', download: 200, start: '2026-11-04T12:00:10Z', metadata: { host: 'gamma.example' } })
const rates = new Map<string, Rate>([
  ['a', { upRate: 1, downRate: 50 }],
  ['b', { upRate: 1, downRate: 50 }],
  ['c', { upRate: null, downRate: null }],
])

describe('parseFilter / filterToQuery', () => {
  it('defaults to ↓/s descending with no filters', () => {
    expect(parseFilter({})).toEqual(DEFAULT_FILTER)
    expect(filterToQuery(DEFAULT_FILTER)).toEqual({})
  })

  it('round-trips and rejects junk values', () => {
    const f = parseFilter({ q: 'x', inbound: 'hy2', net: 'udp', sort: 'age', dir: 'desc', group: 'eu' })
    expect(f).toMatchObject({ q: 'x', inbound: 'hy2', net: 'udp', sort: 'age', dir: 'desc', group: 'eu' })
    expect(parseFilter(filterToQuery(f))).toEqual(f)
    expect(parseFilter({ net: 'icmp', sort: 'nope', dir: 'up' })).toEqual(DEFAULT_FILTER)
  })

  it('gives a new sort column its natural direction', () => {
    expect(parseFilter({ sort: 'dest' }).dir).toBe('asc')
  })
})

describe('matches', () => {
  const f = (patch: object) => ({ ...DEFAULT_FILTER, ...patch })
  it('filters by facet, network, group and text', () => {
    expect([a, b, c].filter((x) => matches(x, f({ inbound: 'hy2' }))).map((x) => x.id)).toEqual(['b'])
    expect([a, b, c].filter((x) => matches(x, f({ exit: 'DIRECT' }))).map((x) => x.id)).toEqual(['b'])
    expect([a, b, c].filter((x) => matches(x, f({ net: 'tcp' }))).map((x) => x.id)).toEqual(['a', 'c'])
    expect([a, b, c].filter((x) => matches(x, f({ group: 'eu' }))).map((x) => x.id)).toEqual(['a', 'c'])
    expect([a, b, c].filter((x) => matches(x, f({ rule: 'hy2 (root): match all' }))).map((x) => x.id)).toEqual(['b'])
    expect([a, b, c].filter((x) => matches(x, f({ q: 'GAMMA' }))).map((x) => x.id)).toEqual(['c'])
    expect([a, b, c].filter((x) => matches(x, f({ q: '1.1.1.1' }))).map((x) => x.id)).toEqual(['b'])
  })
})

describe('sortConnections', () => {
  it('sorts by rate with unknown last, ties broken by age then id', () => {
    expect(sortConnections([c, b, a], 'down', 'desc', rates).map((x) => x.id)).toEqual(['a', 'b', 'c'])
    // Same input in a different order gives the same output: stable across frames.
    expect(sortConnections([b, a, c], 'down', 'desc', rates).map((x) => x.id)).toEqual(['a', 'b', 'c'])
  })

  it('sorts by totals, destination and age', () => {
    expect(sortConnections([a, b, c], 'downTotal', 'desc', rates).map((x) => x.id)).toEqual(['a', 'c', 'b'])
    expect(sortConnections([a, b, c], 'dest', 'asc', rates).map((x) => x.id)).toEqual(['b', 'a', 'c'])
    // Ascending age = youngest first.
    expect(sortConnections([a, b, c], 'age', 'asc', rates).map((x) => x.id)).toEqual(['c', 'b', 'a'])
  })
})

describe('facets', () => {
  it('counts values in the frame, most common first', () => {
    const fx = facets([a, b, c])
    expect(fx.inbound).toEqual([
      { value: 'reality', label: 'reality · VLESS', count: 2 },
      { value: 'hy2', label: 'hy2 · hysteria2', count: 1 },
    ])
    expect(fx.exit.map((e) => [e.value, e.count])).toEqual([
      ['eu-hy2', 2],
      ['DIRECT', 1],
    ])
  })
})

describe('useConnectionFilter', () => {
  async function setup(path: string, nameOf?: (name: string) => string) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/connections', component: { render: () => null } }],
    })
    await router.push(path)
    let api!: ReturnType<typeof useConnectionFilter>
    const list = shallowRef<Connection[]>([a, b, c])
    const Host = defineComponent({
      setup() {
        api = useConnectionFilter(list, () => rates, nameOf)
        return () => h('div')
      },
    })
    mount(Host, { global: { plugins: [router] } })
    await flushPromises()
    return { api, router }
  }

  it('reads deep links from the URL', async () => {
    const { api } = await setup('/connections?inbound=hy2')
    expect(api.filtered.value.map((x) => x.id)).toEqual(['b'])
    expect(api.active.value).toBe(true)
  })

  it("takes an exit's name on the controller for the one the list has", async () => {
    const shown = a.chains[0]
    const { api } = await setup('/connections?exit=client-9-2', (name) => (name === 'client-9-2' ? shown : name))
    expect(api.filter.value.exit).toBe(shown)
    expect(api.filtered.value.map((x) => x.id)).toContain('a')
  })

  it('finds an exit of one server by a link to it as a group', () => {
    const one = conn({ chains: ['hk'] })
    expect(matches(one, { ...DEFAULT_FILTER, group: 'hk' })).toBe(true)
    expect(matches(one, { ...DEFAULT_FILTER, group: 'nl' })).toBe(false)
  })

  it('writes filter and sort changes back to the URL with replace', async () => {
    const { api, router } = await setup('/connections')
    const before = router.currentRoute.value.fullPath
    api.update({ net: 'udp' })
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ net: 'udp' })
    api.toggleSort('dest')
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ sort: 'dest', dir: 'asc' })
    api.toggleSort('dest')
    await flushPromises()
    expect(router.currentRoute.value.query.dir).toBe('desc')
    api.clear()
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ sort: 'dest', dir: 'desc' })
    expect(before).toBe('/connections')
  })
})
