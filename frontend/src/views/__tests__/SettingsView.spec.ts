import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('VITE_MOCK', 'false')
  // jsdom has none; the table of contents uses it to follow the scroll.
  vi.stubGlobal('IntersectionObserver', class { observe() {} })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.doUnmock('../../lib/runtime-config')
})

describe('SettingsView', () => {
  async function titles(mode: 'hub' | 'direct', features: string[] = []) {
    vi.doMock('../../lib/runtime-config', () => ({ getRuntimeConfig: () => ({ mode }), getRuntimeApiUrl: () => '' }))
    setActivePinia(createPinia())
    const { useSessionStore } = await import('../../stores/session')
    useSessionStore().features = features
    const { shallowMount } = await import('@vue/test-utils')
    const { default: SettingsView } = await import('../SettingsView.vue')
    const { createRouter, createMemoryHistory } = await import('vue-router')
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<i />' } }] })
    const w = shallowMount(SettingsView, { global: { plugins: [router] } })
    return w.findAll('nav a, nav button').map((a) => a.text())
  }

  it('starts with the reader’s own settings in the hub, then what scripts and agents use', async () => {
    expect(await titles('hub', ['api-tokens', 'mcp'])).toEqual(['Account', 'Appearance', 'Latency tests', 'API tokens', 'MCP server', 'About'])
  })

  it('starts with the servers in direct mode', async () => {
    expect((await titles('direct')).slice(0, 4)).toEqual(['Servers', 'Authentication', 'Appearance', 'Latency tests'])
  })
})
