import type { MessageSchema } from '../../../i18n'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

beforeEach(() => vi.stubEnv('VITE_MOCK', 'false'))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.doUnmock('../../../lib/runtime-config')
  vi.doUnmock('../../../composables/useStream')
})

describe('config nav item', () => {
  async function mountNav(mode: 'hub' | 'direct', features: string[], at = '/dashboard') {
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
    const names = ['dashboard', 'connections', 'proxies', 'rules', 'logs', 'listeners', 'users', 'exits', 'routing', 'certificates', 'global', 'config', 'settings']
    const router = createRouter({
      history: createMemoryHistory(),
      routes: names.map((name) => ({ path: `/${name}`, name, component: stub })),
    })
    // English's static areas only: the sidebar is in the main bundle, so it may not need a lazy one.
    const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } as unknown as { en: MessageSchema } })
    await router.push(at)
    return mount(SidebarNav, { attachTo: document.body, global: { plugins: [router, i18n] } })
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

  it('lists Users after Listeners only with users', async () => {
    const features = ['config-apply', 'forms-listeners', 'forms-exits']
    const labels = async (f: string[]) => (await mountNav('hub', f)).get('[role="group"]').findAll('a').map((a) => a.attributes('aria-label'))
    expect(await labels([...features, 'users'])).toEqual(['Listeners', 'Users', 'Exits', 'Config'])
    expect(await labels(features)).not.toContain('Users')
  })

  it('lists Exits between Listeners and Config only with forms-exits', async () => {
    const w = await mountNav('hub', ['config-apply', 'forms-listeners', 'forms-exits'])
    expect(w.get('[role="group"]').findAll('a').map((a) => a.attributes('aria-label'))).toEqual(['Listeners', 'Exits', 'Config'])
    const without = await mountNav('hub', ['config-apply', 'forms-listeners'])
    expect(without.findAll('a').map((a) => a.attributes('aria-label'))).not.toContain('Exits')
  })

  it('lists Routing after Exits only with forms-routing, and in the phone Configure menu', async () => {
    const features = ['config-apply', 'forms-listeners', 'forms-exits', 'forms-routing']
    const w = await mountNav('hub', features)
    expect(w.get('[role="group"]').findAll('a').map((a) => a.attributes('aria-label'))).toEqual(['Listeners', 'Exits', 'Routing', 'Config'])
    const without = await mountNav('hub', ['config-apply', 'forms-listeners', 'forms-exits'])
    expect(without.findAll('a').map((a) => a.attributes('aria-label'))).not.toContain('Routing')
    w.unmount()
    without.unmount()
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 768px)', addEventListener() {}, removeEventListener() {} }))
    try {
      const phone = await mountNav('hub', features, '/routing')
      const button = phone.get('[data-test="nav-menu-configure"]')
      expect(button.attributes('aria-label')).toBe('Configure: Routing is open')
      const panel = phone.get(`#${button.attributes('aria-controls')}`)
      expect(panel.findAll('a').map((a) => a.attributes('aria-label'))).toEqual(['Listeners', 'Exits', 'Routing', 'Config'])
      phone.unmount()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('lists Certificates after Routing only with forms-certificates, and in the phone Configure menu', async () => {
    const features = ['config-apply', 'forms-listeners', 'forms-exits', 'forms-routing', 'forms-certificates']
    const w = await mountNav('hub', features)
    expect(w.get('[role="group"]').findAll('a').map((a) => a.attributes('aria-label'))).toEqual(['Listeners', 'Exits', 'Routing', 'Certificates', 'Config'])
    const without = await mountNav('hub', ['config-apply', 'forms-listeners', 'forms-exits', 'forms-routing'])
    expect(without.findAll('a').map((a) => a.attributes('aria-label'))).not.toContain('Certificates')
    w.unmount()
    without.unmount()
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 768px)', addEventListener() {}, removeEventListener() {} }))
    try {
      const phone = await mountNav('hub', features, '/certificates')
      const button = phone.get('[data-test="nav-menu-configure"]')
      expect(button.attributes('aria-label')).toBe('Configure: Certificates is open')
      const panel = phone.get(`#${button.attributes('aria-controls')}`)
      expect(panel.findAll('a').map((a) => a.attributes('aria-label'))).toEqual(['Listeners', 'Exits', 'Routing', 'Certificates', 'Config'])
      phone.unmount()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('lists Global last in Configure, before Config, only with forms-global, and in the phone Configure menu', async () => {
    const features = ['config-apply', 'forms-listeners', 'forms-exits', 'forms-routing', 'forms-certificates', 'forms-global']
    const all = ['Listeners', 'Exits', 'Routing', 'Certificates', 'Global', 'Config']
    const w = await mountNav('hub', features)
    expect(w.get('[role="group"]').findAll('a').map((a) => a.attributes('aria-label'))).toEqual(all)
    const without = await mountNav('hub', features.filter((f) => f !== 'forms-global'))
    expect(without.findAll('a').map((a) => a.attributes('aria-label'))).not.toContain('Global')
    w.unmount()
    without.unmount()
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 768px)', addEventListener() {}, removeEventListener() {} }))
    try {
      const phone = await mountNav('hub', features, '/global')
      const button = phone.get('[data-test="nav-menu-configure"]')
      expect(button.attributes('aria-label')).toBe('Configure: Global is open')
      const panel = phone.get(`#${button.attributes('aria-controls')}`)
      expect(panel.findAll('a').map((a) => a.attributes('aria-label'))).toEqual(all)
      phone.unmount()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  describe('on a phone (the top bar)', () => {
    beforeEach(() => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 768px)', addEventListener() {}, removeEventListener() {} }))
    })
    const visible = (el: { attributes(): Record<string, string> }) => !(el.attributes().style ?? '').includes('display: none')

    it('folds Configure into one item that opens its pages, and keeps the bar to seven items', async () => {
      const w = await mountNav('hub', ['config-apply', 'forms-listeners'])
      const bar = w.findAll('.sidebar-nav > .nav-section a').map((a) => a.attributes('aria-label'))
      expect(bar).toEqual(['Dashboard', 'Connections', 'Proxies', 'Rules', 'Logs'])
      const button = w.get('[data-test="nav-menu-configure"]')
      expect(button.attributes('aria-expanded')).toBe('false')
      const panel = w.get(`#${button.attributes('aria-controls')}`)
      expect(visible(panel)).toBe(false)
      // The panel is the labelled group, with its two links.
      expect(panel.attributes('role')).toBe('group')
      expect(w.get(`#${panel.attributes('aria-labelledby')}`).text()).toBe('Configure')
      expect(panel.findAll('a').map((a) => a.attributes('aria-label'))).toEqual(['Listeners', 'Config'])

      await button.trigger('click')
      expect(button.attributes('aria-expanded')).toBe('true')
      expect(visible(panel)).toBe(true)
      // Escape closes it and puts focus back on its button.
      await panel.get('a').trigger('keydown', { key: 'Escape' })
      expect(button.attributes('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(button.element)
    })

    it('closes an open menu when its own button is tapped again', async () => {
      const w = await mountNav('hub', ['config-apply', 'forms-listeners'])
      const button = w.get('[data-test="nav-menu-configure"]')
      const panel = w.get(`#${button.attributes('aria-controls')}`)
      await button.trigger('click')
      expect(button.attributes('aria-expanded')).toBe('true')
      await button.trigger('click')
      expect(button.attributes('aria-expanded')).toBe('false')
      expect(visible(panel)).toBe(false)
    })

    it('marks the folded item that holds the current page', async () => {
      const w = await mountNav('hub', ['config-apply', 'forms-listeners'], '/listeners')
      const button = w.get('[data-test="nav-menu-configure"]')
      expect(button.classes()).toContain('active')
      expect(button.attributes('aria-label')).toBe('Configure: Listeners is open')
      expect(w.get('[data-test="nav-menu-more"]').classes()).not.toContain('active')
    })

    it('puts Settings, the theme and sign-out in More, one menu open at a time', async () => {
      const w = await mountNav('hub', ['config-apply', 'forms-listeners'], '/settings')
      const more = w.get('[data-test="nav-menu-more"]')
      expect(more.classes()).toContain('active')
      const panel = w.get(`#${more.attributes('aria-controls')}`)
      expect(panel.get('a').text()).toBe('Settings')
      expect(panel.text()).toContain('Sign out')
      await w.get('[data-test="nav-menu-configure"]').trigger('click')
      await more.trigger('click')
      expect(more.attributes('aria-expanded')).toBe('true')
      expect(w.get('[data-test="nav-menu-configure"]').attributes('aria-expanded')).toBe('false')
    })

    it('has no Configure item in direct mode, and More still holds Settings', async () => {
      const w = await mountNav('direct', ['config-apply'])
      expect(w.find('[data-test="nav-menu-configure"]').exists()).toBe(false)
      expect(w.get('#nav-menu-more').get('a').text()).toBe('Settings')
    })
  })
})
