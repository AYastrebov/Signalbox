import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, shallowRef } from 'vue'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import type { ConnectionsResponse } from '../../types/api'
import { conn } from '../../utils/__tests__/fixtures'

const frame = shallowRef<ConnectionsResponse | null>(null)
vi.mock('../../composables/streams', () => ({ useConnections: () => ({ state: frame }) }))
const api = vi.hoisted(() => ({ fetchRules: vi.fn(), fetchProxies: vi.fn() }))
vi.mock('../../composables/useApi', () => ({ useApi: () => api }))

import RulesView from '../RulesView.vue'

enableAutoUnmount(afterEach)
beforeEach(() => {
  setActivePinia(createPinia())
  frame.value = null
  api.fetchRules.mockReset()
  api.fetchProxies.mockReset().mockResolvedValue({})
})

describe('RulesView', () => {
  it('retries a failed first load when connections start arriving', async () => {
    api.fetchRules.mockRejectedValueOnce(new Error('HTTP 502'))
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: RulesView }, { path: '/c', name: 'connections', component: { render: () => null } }] })
    await router.push('/')
    const w = mount(RulesView, { global: { plugins: [router] } })
    await flushPromises()
    expect(w.find('.error-banner').text()).toBe('HTTP 502')

    api.fetchRules.mockResolvedValueOnce([{ index: 0, type: 'Shoes', payload: 'reality (root): match all', proxy: 'DIRECT', size: -1, shoes: { inbound: 'reality', scope: 'root' } }])
    frame.value = { downloadTotal: 0, uploadTotal: 0, memory: 0, connections: [conn({ shoesGeneration: 1 })] }
    await nextTick()
    await flushPromises()
    expect(w.find('.error-banner').exists()).toBe(false)
    expect(w.find('.rules-section').text()).toContain('reality')
  })

  it("puts a rule's criteria in words", async () => {
    const r = (index: number, criteria: string, proxy: string) => ({ index, type: 'Shoes', payload: `inbound-9 (root): ${criteria}`, proxy, size: -1, shoes: { inbound: 'inbound-9', scope: 'root' } })
    api.fetchRules.mockResolvedValueOnce([
      r(0, '{"masks":["example.net","10.0.0.0/8"]}', 'REJECT'),
      r(1, '{"all":[{"masks":["127.0.0.4/32"]},{"network":["tcp"]}]}', 'fastest'),
    ])
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: RulesView }, { path: '/c', name: 'connections', component: { render: () => null } }, { path: '/p', name: 'proxies', component: { render: () => null } }] })
    await router.push('/')
    const w = mount(RulesView, { global: { plugins: [router] } })
    await flushPromises()
    expect(w.findAll('.criteria').map((c) => c.text())).toEqual(['example.net, 10.0.0.0/8', '127.0.0.4/32 and TCP'])
  })

  it("says This server for a listener's default route, never shoes' name for it", async () => {
    const leaf = (name: string, type: string) => ({ name, type, udp: true, alive: true, history: [] })
    api.fetchProxies.mockResolvedValue({ 'client-5-1': leaf('client-5-1', 'Direct'), 'client-6-1': leaf('client-6-1', 'VLESS') })
    const r = (index: number, inbound: string, proxy: string) => ({ index, type: 'Shoes', payload: `${inbound} (root): {"masks":"0.0.0.0/0"}`, proxy, size: -1, shoes: { inbound, scope: 'root' } })
    api.fetchRules.mockResolvedValueOnce([r(0, 'ss', 'client-5-1'), r(1, 'hop', 'client-6-1'), r(2, 'shut', 'REJECT')])
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: RulesView }, { path: '/c', name: 'connections', component: { render: () => null } }, { path: '/p', name: 'proxies', component: { render: () => null } }] })
    await router.push('/')
    const w = mount(RulesView, { global: { plugins: [router] } })
    await flushPromises()
    // An unnamed client that isn't direct is a real way out: it keeps its name.
    expect(w.findAll('.chip').map((c) => c.text())).toEqual(['This server', 'exitclient-6-1', 'Blocked'])
    expect(w.findAll('.criteria').map((c) => c.text())).toEqual(['Everything', 'Everything', 'Everything'])
  })
})
