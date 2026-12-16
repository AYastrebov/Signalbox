import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import RouteFlowCard from '../RouteFlowCard.vue'
import RouteFlow from '../RouteFlow.vue'
import RouteFlowList from '../RouteFlowList.vue'
import type { Rate } from '../../../utils/rates'
import { conn } from '../../../utils/__tests__/fixtures'

/** A desktop-width window whose pointer is (or isn't) coarse. */
function stubMedia(coarse: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('pointer: coarse') && coarse,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

async function setup() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/listeners', name: 'listeners', component: { render: () => null } },
      { path: '/connections', name: 'connections', component: { render: () => null } },
    ],
  })
  await router.push('/')
  return mount(RouteFlowCard, {
    props: {
      connections: [conn({ id: 'a', chains: ['DIRECT'], metadata: { inboundName: 'socks', type: 'Socks5' } })],
      rates: new Map<string, Rate>([['a', { downRate: 1024, upRate: 0 }]]),
      inbounds: ['socks'],
      loading: false,
    },
    global: { plugins: [router] },
  })
}

enableAutoUnmount(afterEach)
beforeEach(() => setActivePinia(createPinia()))
afterEach(() => vi.unstubAllGlobals())

describe('RouteFlowCard', () => {
  it('says that no listener runs and where to add one, or only that it knows of none', async () => {
    const w = await setup()
    await w.setProps({ connections: [], inbounds: [], noListeners: true })
    expect(w.get('[data-test="no-listeners"]').text()).toContain('No listener is running.')
    expect(w.get('[data-test="no-listeners"] a').attributes('href')).toBe('/listeners')
    await w.setProps({ noListeners: false })
    expect(w.find('[data-test="no-listeners"]').exists()).toBe(false)
    expect(w.text()).toContain('No listeners reported yet.')
  })

  it('draws the diagram for a mouse on a wide screen', async () => {
    stubMedia(false)
    const w = await setup()
    expect(w.findComponent(RouteFlow).exists()).toBe(true)
    expect(w.findComponent(RouteFlowList).exists()).toBe(false)
  })

  it('uses the ranked lists on a wide touch screen, where diagram targets cannot reach 44 px', async () => {
    stubMedia(true)
    const w = await setup()
    expect(w.findComponent(RouteFlowList).exists()).toBe(true)
    expect(w.findComponent(RouteFlow).exists()).toBe(false)
  })
})
