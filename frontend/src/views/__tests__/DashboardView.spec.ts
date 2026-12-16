import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { shallowRef } from 'vue'
import { setLocale } from '../../i18n'

const mode = vi.hoisted(() => ({ value: 'hub' as 'hub' | 'direct' }))
vi.mock('../../lib/app-mode', async (orig) => ({
  ...(await orig<typeof import('../../lib/app-mode')>()),
  getAppMode: () => mode.value,
}))
vi.mock('../../composables/useApi', () => ({
  useApi: () => ({
    fetchVersion: () => new Promise(() => {}),
    fetchConfigs: () => new Promise(() => {}),
  }),
}))
vi.mock('../../composables/streams', () => {
  const stream = () => ({ state: shallowRef(null), status: shallowRef('connecting') })
  return { TRAFFIC_HISTORY: 60, useTraffic: stream, useMemory: stream, useConnections: stream }
})
vi.mock('../../composables/useInbounds', () => ({
  useInbounds: () => ({ inbounds: shallowRef([]), loaded: shallowRef(true), error: shallowRef(null) }),
}))

import DashboardView from '../DashboardView.vue'
import { useServerStore } from '../../stores/server'
import { useSessionStore } from '../../stores/session'
import RouteFlowCard from '../../components/dashboard/RouteFlowCard.vue'

function mountDashboard() {
  const wrapper = mount(DashboardView, {
    global: { stubs: { TrafficCard: true, RouteFlowCard: true, TopDestinationsCard: true } },
  })
  return wrapper
}

describe('DashboardView controller label', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubEnv('VITE_MOCK', 'false')
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    mode.value = 'hub'
    await setLocale('en')
  })

  it('names the hub in hub mode, in English and Russian', async () => {
    mode.value = 'hub'
    const wrapper = mountDashboard()
    await flushPromises()
    expect(wrapper.text()).toContain('hub (local)')

    await setLocale('ru')
    await flushPromises()
    expect(wrapper.text()).toContain('хаб (локально)')
  })

  it('names the controller host in direct mode, never the hub', async () => {
    mode.value = 'direct'
    vi.spyOn(useServerStore(), 'getResolvedUrl').mockReturnValue('http://10.0.0.2:9090')
    const wrapper = mountDashboard()
    await flushPromises()
    expect(wrapper.text()).toContain('10.0.0.2:9090')
    expect(wrapper.text()).not.toContain('hub (local)')
  })
  it('sends a reader with no listeners to the page that adds one, where there is such a page', async () => {
    expect(mountDashboard().findComponent(RouteFlowCard).props('noListeners')).toBe(false)
    useSessionStore().features = ['forms-listeners']
    expect(mountDashboard().findComponent(RouteFlowCard).props('noListeners')).toBe(true)
  })
})
