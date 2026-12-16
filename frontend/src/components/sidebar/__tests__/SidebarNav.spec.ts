import type { MessageSchema } from '../../../i18n'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

beforeEach(() => {
  vi.stubEnv('VITE_MOCK', 'false')
  localStorage.clear()
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.doUnmock('../../../lib/runtime-config')
  vi.doUnmock('../../../composables/useStream')
})

describe('the sidebar', () => {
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
    const names = ['dashboard', 'connections', 'logs', 'listeners', 'users', 'exits', 'routing', 'certificates', 'global', 'config', 'settings', 'login']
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

  const ALL = ['config-apply', 'forms-listeners', 'users', 'forms-exits', 'forms-routing', 'forms-certificates', 'forms-global']
  const links = (w: { findAll(s: string): { attributes(n: string): string | undefined }[] }, within = '') =>
    w.findAll(`${within} a`).map((a) => a.attributes('aria-label'))
  const visible = (el: { attributes(): Record<string, string> }) => !(el.attributes().style ?? '').includes('display: none')

  it('orders the hub by job: the everyday pages, then Activity, then Advanced', async () => {
    const w = await mountNav('hub', ALL)
    expect(links(w)).toEqual([
      'Dashboard', 'Listeners', 'Users',
      'Connections', 'Exits', 'Routing', 'Logs',
      'Certificates', 'Global', 'Config',
      'Settings',
    ])
    // Each group is exposed to assistive tech: a labelled group holding its links.
    const [activity, advanced] = w.findAll('[role="group"]')
    expect(w.get(`#${activity.attributes('aria-labelledby')}`).text()).toBe('Activity')
    expect(links(activity)).toEqual(['Connections', 'Exits', 'Routing', 'Logs'])
    expect(w.get(`#${advanced.attributes('aria-labelledby')}`).text()).toBe('Advanced')
    expect(links(advanced)).toEqual(['Certificates', 'Global', 'Config'])
    expect(w.find('.nav-group').attributes('aria-hidden')).toBeUndefined()
  })

  it.each([
    ['Listeners', 'forms-listeners'],
    ['Users', 'users'],
    ['Certificates', 'forms-certificates'],
    ['Global', 'forms-global'],
    ['Config', 'config-apply'],
  ])('lists %s only with %s', async (label, feature) => {
    expect(links(await mountNav('hub', ALL))).toContain(label)
    expect(links(await mountNav('hub', ALL.filter((f) => f !== feature)))).not.toContain(label)
  })

  it('lists Exits and Routing whatever the hub’s forms offer: they show what runs', async () => {
    expect(links(await mountNav('hub', []))).toEqual(expect.arrayContaining(['Exits', 'Routing']))
  })

  it('keeps direct mode one flat list, without headings', async () => {
    const w = await mountNav('direct', ALL)
    expect(links(w)).toEqual(['Dashboard', 'Connections', 'Exits', 'Routing', 'Logs', 'Settings'])
    expect(w.find('.nav-group').exists()).toBe(false)
    expect(w.find('[role="group"]').exists()).toBe(false)
  })

  describe('Advanced', () => {
    const parts = (w: Awaited<ReturnType<typeof mountNav>>) => {
      const button = w.get('[data-test="nav-group-advanced"]')
      return { button, items: w.get(`#${button.attributes('aria-controls')}`) }
    }

    it('is closed until asked for, and remembers being opened', async () => {
      const w = await mountNav('hub', ALL)
      const { button, items } = parts(w)
      expect(button.attributes('aria-expanded')).toBe('false')
      expect(visible(items)).toBe(false)
      // Activity has a plain heading: it is always open.
      expect(w.findAll('[role="group"]').filter(visible)).toHaveLength(1)

      await button.trigger('click')
      expect(button.attributes('aria-expanded')).toBe('true')
      expect(visible(items)).toBe(true)
      w.unmount()

      const again = parts(await mountNav('hub', ALL))
      expect(again.button.attributes('aria-expanded')).toBe('true')
      await again.button.trigger('click')
      expect(visible(again.items)).toBe(false)
      expect(parts(await mountNav('hub', ALL)).button.attributes('aria-expanded')).toBe('false')
    })

    it('opens for a page inside it, and says so when closed over one', async () => {
      const w = await mountNav('hub', ALL, '/certificates')
      const { button, items } = parts(w)
      expect(button.attributes('aria-expanded')).toBe('true')
      expect(items.get('a.active').attributes('aria-label')).toBe('Certificates')
      expect(button.classes()).not.toContain('holds')
      await button.trigger('click')
      expect(visible(items)).toBe(false)
      expect(button.classes()).toContain('holds')
    })

    it('opens when you go to one of its pages', async () => {
      const w = await mountNav('hub', ALL)
      const { button } = parts(w)
      expect(button.attributes('aria-expanded')).toBe('false')
      await w.vm.$router.push('/config')
      await w.vm.$nextTick()
      expect(button.attributes('aria-expanded')).toBe('true')
    })

    it('works without storage', async () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
      try {
        const { button } = parts(await mountNav('hub', ALL))
        await button.trigger('click')
        expect(button.attributes('aria-expanded')).toBe('true')
      } finally {
        vi.restoreAllMocks()
      }
    })
  })

  describe('on a phone (the top bar)', () => {
    beforeEach(() => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 768px)', addEventListener() {}, removeEventListener() {} }))
    })
    const bar = (w: Awaited<ReturnType<typeof mountNav>>) => links(w, '.sidebar-nav > .nav-section')

    it('holds five named items: three pages, Activity and More', async () => {
      const w = await mountNav('hub', ALL)
      expect(bar(w)).toEqual(['Dashboard', 'Listeners', 'Users'])
      expect(w.get('.sidebar').classes()).toContain('labelled')
      const button = w.get('[data-test="nav-menu-activity"]')
      expect(button.text()).toBe('Activity')
      expect(w.get('[data-test="nav-menu-more"]').text()).toBe('More')
      expect(button.attributes('aria-expanded')).toBe('false')
      const panel = w.get(`#${button.attributes('aria-controls')}`)
      expect(visible(panel)).toBe(false)
      // The panel is the labelled group, with the live views.
      expect(panel.attributes('role')).toBe('group')
      expect(w.get(`#${panel.attributes('aria-labelledby')}`).text()).toBe('Activity')
      expect(links(panel)).toEqual(['Connections', 'Exits', 'Routing', 'Logs'])

      await button.trigger('click')
      expect(button.attributes('aria-expanded')).toBe('true')
      expect(visible(panel)).toBe(true)
      // Escape closes it and puts focus back on its button.
      await panel.get('a').trigger('keydown', { key: 'Escape' })
      expect(button.attributes('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(button.element)
    })

    it('closes an open menu when its own button is tapped again', async () => {
      const w = await mountNav('hub', ALL)
      const button = w.get('[data-test="nav-menu-activity"]')
      const panel = w.get(`#${button.attributes('aria-controls')}`)
      await button.trigger('click')
      expect(button.attributes('aria-expanded')).toBe('true')
      await button.trigger('click')
      expect(button.attributes('aria-expanded')).toBe('false')
      expect(visible(panel)).toBe(false)
    })

    it('marks the folded item that holds the current page', async () => {
      const w = await mountNav('hub', ALL, '/logs')
      const button = w.get('[data-test="nav-menu-activity"]')
      expect(button.classes()).toContain('active')
      expect(button.attributes('aria-label')).toBe('Activity: Logs is open')
      expect(w.get('[data-test="nav-menu-more"]').classes()).not.toContain('active')
    })

    it('puts Settings, the Advanced pages, the theme and sign-out in More, one menu open at a time', async () => {
      const w = await mountNav('hub', ALL, '/settings')
      const more = w.get('[data-test="nav-menu-more"]')
      expect(more.classes()).toContain('active')
      const panel = w.get(`#${more.attributes('aria-controls')}`)
      expect(panel.findAll('a').map((a) => a.text())).toEqual(['Settings', 'Certificates', 'Global', 'Config'])
      const group = panel.get('[role="group"]')
      expect(w.get(`#${group.attributes('aria-labelledby')}`).text()).toBe('Advanced')
      expect(group.findAll('a')).toHaveLength(3)
      expect(panel.text()).toContain('Sign out')
      // The sidebar's switch for Advanced has no place in the bar.
      expect(w.find('[data-test="nav-group-advanced"]').exists()).toBe(false)
      await w.get('[data-test="nav-menu-activity"]').trigger('click')
      await more.trigger('click')
      expect(more.attributes('aria-expanded')).toBe('true')
      expect(w.get('[data-test="nav-menu-activity"]').attributes('aria-expanded')).toBe('false')
    })

    it('names the Advanced page that is open on More', async () => {
      const w = await mountNav('hub', ALL, '/certificates')
      const more = w.get('[data-test="nav-menu-more"]')
      expect(more.classes()).toContain('active')
      expect(more.attributes('aria-label')).toBe('More: Certificates is open')
    })

    it('keeps the five views in the bar, as icons, without Listeners or Users', async () => {
      for (const w of [await mountNav('direct', ALL), await mountNav('hub', ['config-apply'])]) {
        expect(bar(w)).toEqual(['Dashboard', 'Connections', 'Exits', 'Routing', 'Logs'])
        expect(w.find('[data-test="nav-menu-activity"]').exists()).toBe(false)
        expect(w.get('.sidebar').classes()).not.toContain('labelled')
      }
      expect((await mountNav('direct', ALL)).get('#nav-menu-more').findAll('a').map((a) => a.text())).toEqual(['Settings'])
      expect((await mountNav('hub', ['config-apply'])).get('#nav-menu-more').findAll('a').map((a) => a.text())).toEqual(['Settings', 'Config'])
    })
  })

  it('signs out of the hub and goes to sign-in, also when the hub did not confirm it', async () => {
    for (const confirmed of [true, false]) {
      const w = await mountNav('hub', ALL)
      const { useSessionStore } = await import('../../../stores/session')
      const logout = vi.spyOn(useSessionStore(), 'logout').mockResolvedValue(confirmed)
      await w.get('.lock-btn').trigger('click')
      expect(logout).toHaveBeenCalledOnce()
      await vi.waitFor(() => expect(w.vm.$router.currentRoute.value.name).toBe('login'))
    }
  })
})
