import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

beforeEach(() => vi.stubEnv('VITE_MOCK', 'false'))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.doUnmock('../../../lib/runtime-config')
  vi.doUnmock('../../../composables/useStream')
})

describe('config nav item', () => {
  async function mountNav(mode: 'hub' | 'direct', features: string[]) {
    vi.resetModules()
    vi.doMock('../../../lib/runtime-config', () => ({ getRuntimeConfig: () => ({ mode }), getRuntimeApiUrl: () => '' }))
    vi.doMock('../../../composables/useStream', () => ({ useStreamHealth: () => ({ health: { value: 'idle' }, error: { value: null } }) }))
    setActivePinia(createPinia())
    const { useSessionStore } = await import('../../../stores/session')
    useSessionStore().features = features
    const { mount } = await import('@vue/test-utils')
    const { createI18n } = await import('vue-i18n')
    const { default: en } = await import('../../../i18n/locales/en')
    const { createRouter, createMemoryHistory } = await import('vue-router')
    const { default: SidebarNav } = await import('../../../components/sidebar/SidebarNav.vue')
    const stub = { template: '<div />' }
    const names = ['dashboard', 'connections', 'proxies', 'rules', 'logs', 'listeners', 'config', 'settings']
    const router = createRouter({
      history: createMemoryHistory(),
      routes: names.map((name) => ({ path: `/${name}`, name, component: stub })),
    })
    const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
    return mount(SidebarNav, { global: { plugins: [router, i18n] } })
  }

  it('shows Config in hub mode with the feature', async () => {
    const w = await mountNav('hub', ['config-apply'])
    expect(w.text()).toContain('Config')
  })

  it('hides it without the feature', async () => {
    const w = await mountNav('hub', ['controller-proxy'])
    expect(w.text()).not.toContain('Config')
  })

  it('hides it in direct mode', async () => {
    const w = await mountNav('direct', ['config-apply'])
    expect(w.text()).not.toContain('Config')
  })

  it('shows Listeners under a Configure heading only with forms-listeners', async () => {
    const w = await mountNav('hub', ['config-apply', 'forms-listeners'])
    const labels = w.findAll('a').map((a) => a.attributes('aria-label'))
    expect(labels.slice(-3)).toEqual(['Listeners', 'Config', 'Settings'])
    // The group is exposed to assistive tech: a labelled group holding its two links.
    const group = w.get('[role="group"]')
    expect(w.get(`#${group.attributes('aria-labelledby')}`).text()).toBe('Configure')
    expect(group.findAll('a').map((a) => a.attributes('aria-label'))).toEqual(['Listeners', 'Config'])
    expect(w.find('.nav-group').attributes('aria-hidden')).toBeUndefined()
    const without = await mountNav('hub', ['config-apply'])
    expect(without.findAll('a').map((a) => a.attributes('aria-label'))).not.toContain('Listeners')
  })
})
