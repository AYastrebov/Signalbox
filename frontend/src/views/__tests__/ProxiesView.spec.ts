import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shallowRef } from 'vue'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import type { GroupProxy, Proxy, RelayProxy } from '../../types/api'

const leaf = (name: string): Proxy => ({ name, type: 'VLESS', udp: true, alive: true, history: [] })
const g = (name: string, testUrl: string): GroupProxy => ({ name, type: 'URLTest', all: ['shared'], now: 'shared', testUrl, health: 'healthy', udp: true, alive: true, history: [] })

// Captured from shoes 0.3.7: a selector's named two-hop member.
const relay: RelayProxy = { name: 'via-hops', type: 'Relay', all: ['shared', 'one'], udp: false, alive: true, history: [] }

const state = vi.hoisted(() => ({ test: vi.fn(), testGroup: vi.fn(), select: vi.fn() }))
vi.mock('../../composables/useProxies', async () => {
  const { shallowRef: ref } = await import('vue')
  return {
    useProxies: () => ({
      proxies: ref({ shared: leaf('shared'), one: g('one', 'https://one.test/'), two: g('two', 'https://two.test/'), 'via-hops': relay }),
      error: ref(null),
      testing: ref(new Set()),
      results: ref(new Map()),
      groupErrors: ref(new Map()),
      switching: ref(new Set()),
      ...state,
    }),
  }
})
vi.mock('../../composables/streams', () => ({ useConnections: () => ({ state: shallowRef(null) }) }))

import ProxiesView from '../ProxiesView.vue'
import { useSettingsStore } from '../../stores/settings'

enableAutoUnmount(afterEach)
beforeEach(() => {
  setActivePinia(createPinia())
  state.test.mockClear()
  state.testGroup.mockClear()
})

describe('ProxiesView probe URLs', () => {
  it("uses the invoking group's test URL for members, and the setting for exits", async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: ProxiesView }, { path: '/c', name: 'connections', component: { render: () => null } }] })
    await router.push('/')
    const w = mount(ProxiesView, { global: { plugins: [router] } })
    await flushPromises()
    const settings = useSettingsStore()
    // The same member, tested from each group's card.
    await w.find('#proxy-two .test').trigger('click')
    expect(state.test).toHaveBeenLastCalledWith('shared', 'https://two.test/')
    await w.find('#proxy-one .test').trigger('click')
    expect(state.test).toHaveBeenLastCalledWith('shared', 'https://one.test/')
    await w.find('#proxy-two .head .ui-btn').trigger('click')
    expect(state.testGroup).toHaveBeenLastCalledWith('two', 'https://two.test/')
    // The standalone exit card ignores the groups' URLs.
    await w.find('[aria-labelledby="exits-title"] article.exit .test').trigger('click')
    expect(state.test).toHaveBeenLastCalledWith('shared', settings.probeUrl)
  })
})

describe('ProxiesView Relay nodes', () => {
  it('lists a Relay under Chains with its hops, not among the exits', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: ProxiesView }, { path: '/c', name: 'connections', component: { render: () => null } }] })
    await router.push('/')
    const w = mount(ProxiesView, { global: { plugins: [router] } })
    await flushPromises()
    const chains = w.get('[aria-labelledby="chains-title"]')
    expect(chains.get('#chains-title').text()).toBe('Chains')
    const card = chains.get('#proxy-via-hops')
    expect(card.get('[data-test="relay-hops"]').text()).toBe('Hops: shared → one')
    expect(card.text()).toContain('Relay')
    // Connections name the hops, never the Relay: no link to them, no live load.
    expect(card.find('a').exists()).toBe(false)
    expect(card.find('.live').exists()).toBe(false)
    expect(w.get('[aria-labelledby="exits-title"]').find('#proxy-via-hops').exists()).toBe(false)
    // Its test probes the whole path, with the configured URL.
    await card.get('.test').trigger('click')
    expect(state.test).toHaveBeenLastCalledWith('via-hops', useSettingsStore().probeUrl)
  })
})
