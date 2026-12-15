import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shallowRef } from 'vue'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import type { Proxy, Rule } from '../../types/api'

const leaf = (name: string, type = 'Direct'): Proxy => ({ name, type, udp: true, alive: true, history: [] })
const rule = (index: number, inbound: string, proxy: string): Rule => ({
  index,
  type: 'Shoes',
  payload: `${inbound} (root): match all`,
  proxy,
  size: 0,
  shoes: { inbound, scope: 'root' },
})

// The Oracle hub's shape: three listeners without rules, one with allow-all-direct.
const proxies = shallowRef<Record<string, Proxy>>({})
const state = vi.hoisted(() => ({ test: vi.fn(), testGroup: vi.fn(), select: vi.fn(), fetchRules: vi.fn() }))
vi.mock('../../composables/useProxies', async () => {
  const { shallowRef: ref } = await import('vue')
  return {
    useProxies: () => ({
      proxies,
      error: ref(null),
      testing: ref(new Set()),
      results: ref(new Map()),
      groupErrors: ref(new Map()),
      switching: ref(new Set()),
      test: state.test,
      testGroup: state.testGroup,
      select: state.select,
    }),
  }
})
vi.mock('../../composables/useApi', () => ({ useApi: () => ({ fetchRules: state.fetchRules }) }))
vi.mock('../../composables/streams', () => ({ useConnections: () => ({ state: shallowRef(null) }) }))
vi.mock('../../lib/app-mode', () => ({ getAppMode: () => 'hub' }))

import ProxiesView from '../ProxiesView.vue'
import { useSessionStore } from '../../stores/session'
import { useSettingsStore } from '../../stores/settings'

async function mountView() {
  const stub = { render: () => null }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: ProxiesView },
      { path: '/c', name: 'connections', component: stub },
      { path: '/e', name: 'exits', component: stub },
    ],
  })
  await router.push('/')
  const w = mount(ProxiesView, { global: { plugins: [router] } })
  await flushPromises()
  return w
}

enableAutoUnmount(afterEach)
beforeEach(() => {
  setActivePinia(createPinia())
  proxies.value = Object.fromEntries(
    [leaf('client-5-1'), leaf('client-6-1'), leaf('client-8-1'), leaf('DIRECT'), leaf('REJECT', 'Reject')].map((p) => [p.name, p]),
  )
  state.test.mockClear()
  state.fetchRules.mockReset().mockResolvedValue([
    rule(0, 'shadowsocks', 'client-5-1'),
    rule(1, 'vless-reality', 'client-6-1'),
    rule(2, 'hysteria2', 'client-8-1'),
    rule(3, 'amneziawg', 'REJECT'),
    rule(4, 'amneziawg', 'DIRECT'),
  ])
})

describe('ProxiesView: traffic that leaves directly', () => {
  it("shows listeners' default routes as one Direct card, not as exits", async () => {
    const w = await mountView()
    const exits = w.get('[aria-labelledby="exits-title"]')
    const card = exits.get('[data-test="direct-card"]')
    expect(card.text()).toContain('This server')
    expect(card.get('[data-test="direct-used"]').text()).toBe('Used by shadowsocks, vless-reality, hysteria2, amneziawg')
    expect(exits.find('#proxy-client-5-1').exists()).toBe(false)
    // One way out, many names: Connections lists them all under DIRECT.
    expect(card.get('a').attributes('href')).toBe('/c?exit=DIRECT')
    await card.get('.test').trigger('click')
    expect(state.test).toHaveBeenLastCalledWith('DIRECT', useSettingsStore().probeUrl)
  })

  it('explains an exit and links to the Exits page when there are none', async () => {
    useSessionStore().features = ['forms-exits']
    const w = await mountView()
    const empty = w.get('[data-test="no-exits"]')
    expect(empty.text()).toContain("every listener's traffic leaves straight from this server")
    expect(empty.find('[data-test="exits-link"]').exists()).toBe(true)
  })

  it('says how to add one without the Exits page', async () => {
    const w = await mountView()
    expect(w.get('[data-test="no-exits"]').text()).toContain("add a client group to shoes' config")
    expect(w.find('[data-test="exits-link"]').exists()).toBe(false)
  })

  it('lists a default route with the built-ins, saying whose it is', async () => {
    const w = await mountView()
    await w.get('[data-test="built-ins"]').trigger('click')
    const card = w.get('#proxy-client-5-1')
    expect(card.get('[data-test="default-note"]').text()).toContain('Default route of shadowsocks, the same as DIRECT')
    expect(card.find('a').exists()).toBe(false)
    expect(w.find('#proxy-REJECT').exists()).toBe(true)
  })

  it('keeps a real exit among the exits, and no empty note', async () => {
    proxies.value = { ...proxies.value, nl: leaf('nl', 'VLESS') }
    const w = await mountView()
    expect(w.get('[aria-labelledby="exits-title"]').find('#proxy-nl').exists()).toBe(true)
    expect(w.find('[data-test="no-exits"]').exists()).toBe(false)
  })
})
