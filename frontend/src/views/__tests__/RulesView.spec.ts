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

  it("shows a shoes 0.3.7 rule's masks unwrapped, and a compound expression as printed", async () => {
    const r = (index: number, criteria: string, proxy: string) => ({ index, type: 'Shoes', payload: `inbound-9 (root): ${criteria}`, proxy, size: -1, shoes: { inbound: 'inbound-9', scope: 'root' } })
    api.fetchRules.mockResolvedValueOnce([
      r(0, '{"masks":["example.net","10.0.0.0/8"]}', 'REJECT'),
      r(1, '{"all":[{"masks":["127.0.0.4/32"]},{"network":["tcp"]}]}', 'fastest'),
    ])
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: RulesView }, { path: '/c', name: 'connections', component: { render: () => null } }, { path: '/p', name: 'proxies', component: { render: () => null } }] })
    await router.push('/')
    const w = mount(RulesView, { global: { plugins: [router] } })
    await flushPromises()
    expect(w.findAll('.criteria').map((c) => c.text())).toEqual(['["example.net","10.0.0.0/8"]', '{"all":[{"masks":["127.0.0.4/32"]},{"network":["tcp"]}]}'])
  })
})
