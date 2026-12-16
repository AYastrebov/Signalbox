import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import RouteFlow from '../RouteFlow.vue'
import RouteFlowList from '../RouteFlowList.vue'
import { buildFlow } from '../../../utils/flow'
import type { Rate } from '../../../utils/rates'
import { conn } from '../../../utils/__tests__/fixtures'
import { setLocale } from '../../../i18n'

const graph = buildFlow(
  [
    conn({ id: 'a', chains: ['hk-reality', 'proxy'], metadata: { inboundName: 'reality', type: 'VLESS' } }),
    conn({ id: 'b', chains: ['DIRECT'], metadata: { inboundName: 'local-socks', type: 'Socks5' } }),
  ],
  new Map<string, Rate>([
    ['a', { downRate: 2048, upRate: 0 }],
    ['b', { downRate: 1024, upRate: 0 }],
  ]),
  ['reality', 'local-socks', 'ss-legacy'],
)

// spec 28 B9: a connection through a group's chain member (the Relay `via-home`).
const relayGraph = buildFlow(
  [conn({ id: 'r', chains: ['hk-reality', 'home-wg', 'proxy'], metadata: { inboundName: 'reality', type: 'VLESS' } })],
  new Map<string, Rate>(),
  [],
  [{ name: 'via-home', hops: ['home-wg', 'hk-reality'], groups: ['proxy'] }],
)

async function setup(component: typeof RouteFlow | typeof RouteFlowList, g = graph) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/connections', name: 'connections', component: { render: () => null } },
    ],
  })
  await router.push('/')
  const w = mount(component, { props: { graph: g, metric: 'rate' }, global: { plugins: [router] } })
  return { w, router }
}

enableAutoUnmount(afterEach)
beforeEach(() => setActivePinia(createPinia()))

describe('RouteFlow', () => {
  it('draws every node as a focusable link, idle listeners hollow', async () => {
    const { w } = await setup(RouteFlow)
    const nodes = w.findAll('g.node')
    expect(nodes.map((n) => n.attributes('aria-label')!.split(':')[0])).toEqual([
      'Listener reality',
      'Listener local-socks',
      'Listener ss-legacy',
      'Group proxy',
      'Exit hk-reality',
      'Exit This server',
    ])
    expect(nodes.every((n) => n.attributes('tabindex') === '0')).toBe(true)
    expect(w.find('g.node.idle').attributes('aria-label')).toContain('ss-legacy: idle')
    expect(w.findAll('path.band')).toHaveLength(2)
    expect(w.findAll('table tbody tr')).toHaveLength(6)
  })

  it('highlights a node’s paths on focus and opens Connections on Enter', async () => {
    const { w, router } = await setup(RouteFlow)
    const group = w.findAll('g.node').find((n) => n.attributes('aria-label')!.startsWith('Group proxy'))!
    await group.trigger('focus')
    expect(w.findAll('path.band.hl')).toHaveLength(1)
    expect(w.findAll('path.band.dim')).toHaveLength(1)
    expect(w.find('.tooltip').text()).toContain('proxy')
    await group.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/connections?group=proxy')
  })

  it('flips the tooltip below nodes near the top so the card does not clip it', async () => {
    const { w } = await setup(RouteFlow)
    await w.findAll('g.node')[0].trigger('focus') // top listener
    expect(w.find('.tooltip').classes()).toContain('below')
    await w.findAll('g.node')[2].trigger('focus') // idle listener at the bottom
    expect(w.find('.tooltip').classes()).not.toContain('below')
  })

  it('links listeners and exits with their own filters', async () => {
    const { w, router } = await setup(RouteFlow)
    await w.findAll('g.node')[0].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ inbound: 'reality' })
    await w.findAll('g.node')[5].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ exit: 'DIRECT' })
  })
})

describe('RouteFlow in Russian', () => {
  afterEach(() => setLocale('en'))

  it('names columns from the glossary and plurals the open count', async () => {
    await setLocale('ru')
    const { w } = await setup(RouteFlow)
    const labels = w.findAll('g.node').map((n) => n.attributes('aria-label')!)
    expect(labels[0]).toMatch(/^Вход reality: .*, 1 открытое соединение, передано /)
    expect(labels[3]).toMatch(/^Группа proxy: /)
    expect(labels[5]).toMatch(/^Выход Этот сервер: /)
    expect(w.find('g.node.idle').attributes('aria-label')).toBe('Вход ss-legacy: простаивает. Открыть в «Соединениях»')
  })
})

describe('RouteFlowCard', () => {
  it('exposes the metric switch as toggle buttons', async () => {
    const { default: RouteFlowCard } = await import('../RouteFlowCard.vue')
    // The card shows the diagram or the list by the window's width, and the list links to Connections.
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { render: () => null } },
        { path: '/connections', name: 'connections', component: { render: () => null } },
      ],
    })
    const w = mount(RouteFlowCard, {
      props: { connections: [], rates: new Map(), inbounds: ['a'], loading: false },
      global: { plugins: [router] },
    })
    const buttons = w.findAll('.metric-btn')
    expect(w.find('.metric').attributes('role')).toBe('group')
    expect(buttons.map((b) => b.attributes('aria-pressed'))).toEqual(['true', 'false'])
    await buttons[1].trigger('click')
    expect(buttons.map((b) => b.attributes('aria-pressed'))).toEqual(['false', 'true'])
  })
})

describe('RouteFlowList', () => {
  it('ranks each column with links into Connections', async () => {
    const { w } = await setup(RouteFlowList)
    expect(w.findAll('.section-title').map((t) => t.text())).toEqual(['Listeners', 'Groups', 'Exits'])
    const hrefs = w.findAll('a.item').map((a) => a.attributes('href'))
    expect(hrefs).toContain('/connections?inbound=reality')
    expect(hrefs).toContain('/connections?group=proxy')
    expect(hrefs).toContain('/connections?exit=hk-reality')
    expect(w.find('a.item.idle').text()).toContain('ss-legacy')
  })
})

describe('a chain in the flow (spec 28 B9)', () => {
  it('is an exit named with its hops, linking to its connections by hop', async () => {
    const { w, router } = await setup(RouteFlow, relayGraph)
    const node = w.findAll('g.node').find((n) => n.attributes('aria-label')!.startsWith('Exit via-home'))!
    expect(node.attributes('aria-label')).toContain('Exit via-home (home-wg → hk-reality):')
    expect(w.find('table').text()).toContain('via-home (home-wg → hk-reality)')
    await node.trigger('mouseenter')
    expect(w.get('[data-test="tt-hops"]').text()).toBe('home-wg → hk-reality')
    await node.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ group: 'home-wg', exit: 'hk-reality' })
  })

  it('shows its hops in the ranked list on phones', async () => {
    const { w } = await setup(RouteFlowList, relayGraph)
    const item = w.findAll('a.item').find((a) => a.text().includes('via-home'))!
    expect(item.get('[data-test="hops"]').text()).toBe('home-wg → hk-reality')
    expect(item.attributes('href')).toBe('/connections?group=home-wg&exit=hk-reality')
  })
})
