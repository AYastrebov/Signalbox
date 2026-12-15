import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { enableAutoUnmount, mount, RouterLinkStub } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const route = reactive({ name: 'listeners' })
vi.mock('vue-router', async (original) => ({ ...(await original<object>()), useRoute: () => route }))

import HubHealth from '../HubHealth.vue'
import { forgetHubHealth, noteHubHealth } from '../../../lib/hub-health'
import { useSessionStore } from '../../../stores/session'

const show = () => mount(HubHealth, { global: { stubs: { RouterLink: RouterLinkStub } } })
const DOWN = { state: 'exited', restarts: 4, last_error: 'Address already in use' } as const

enableAutoUnmount(afterEach)
beforeEach(() => {
  route.name = 'listeners'
  forgetHubHealth()
  setActivePinia(createPinia())
  useSessionStore().features = ['config-apply']
})

describe('HubHealth', () => {
  it('is an empty polite live region while all is well', () => {
    const w = show()
    expect(w.get('[role="status"]').attributes('aria-live')).toBe('polite')
    expect(w.text()).toBe('')
  })

  it('says shoes has stopped, with its last error outside the announcement', async () => {
    const w = show()
    noteHubHealth({ shoes: DOWN })
    await w.vm.$nextTick()
    expect(w.get('[data-test="health-down"]').text()).toContain('shoes has stopped')
    const error = w.get('[data-test="health-error"]')
    expect(error.text()).toContain('Address already in use')
    expect(error.attributes('aria-live')).toBe('off')
    expect(w.getComponent(RouterLinkStub).props('to')).toEqual({ name: 'config' })
  })

  it('says it is back, and goes when the hub forgets', async () => {
    const w = show()
    noteHubHealth({ shoes: { state: 'ready', restarts: 1 } })
    await w.vm.$nextTick()
    expect(w.get('[data-test="health-restarted"]').text()).toContain('running again')
    expect(w.findComponent(RouterLinkStub).exists()).toBe(false)
    noteHubHealth({ shoes: { state: 'ready', restarts: 0 } })
    await w.vm.$nextTick()
    expect(w.text()).toBe('')
  })

  it('shows a changed file beside a stopped shoes, and leaves it to the Config page there', async () => {
    const w = show()
    noteHubHealth({ shoes: DOWN, config: { drift: true } })
    await w.vm.$nextTick()
    expect(w.findAll('.health-line')).toHaveLength(2)
    expect(w.findAllComponents(RouterLinkStub)).toHaveLength(1)
    expect(w.find('[data-test="health-drift-config"]').exists()).toBe(true)
    route.name = 'config'
    await w.vm.$nextTick()
    expect(w.find('[data-test="health-drift"]').exists()).toBe(false)
    expect(w.find('[data-test="health-down"]').exists()).toBe(true)
    expect(w.findComponent(RouterLinkStub).exists()).toBe(false)
  })

  it('offers no Config page the hub does not have', () => {
    useSessionStore().features = []
    noteHubHealth({ shoes: DOWN })
    expect(show().findComponent(RouterLinkStub).exists()).toBe(false)
  })

  describe('certificates', () => {
    const soon = { name: 'proxy.example.com', kind: 'files', state: 'soon', not_after: Date.now() / 1000 + 6.5 * 86_400, blocks: true, reason: null } as const
    beforeEach(() => void (useSessionStore().features = ['config-apply', 'forms-certificates']))

    it('warns before one expires, with a way to the page', async () => {
      const w = show()
      noteHubHealth({ certificates: { expired: 0, soon: 1, worst: soon } })
      await w.vm.$nextTick()
      const line = w.get('[data-test="health-certificate"]')
      expect(line.text()).toContain('The certificate for proxy.example.com expires in 6 days.')
      expect(line.text()).not.toContain('more')
      expect(line.classes()).toContain('health-line--warning')
      expect(w.getComponent(RouterLinkStub).props('to')).toEqual({ name: 'certificates' })
      route.name = 'certificates'
      await w.vm.$nextTick()
      expect(w.findComponent(RouterLinkStub).exists()).toBe(false)
      noteHubHealth({ certificates: { expired: 0, soon: 0, worst: null } })
      await w.vm.$nextTick()
      expect(w.text()).toBe('')
    })

    it('says what an expired one blocks, before a changed file, and how many more there are', async () => {
      const w = show()
      noteHubHealth({ config: { drift: true }, certificates: { expired: 2, soon: 1, worst: { ...soon, state: 'expired' } } })
      await w.vm.$nextTick()
      const lines = w.findAll('.health-line')
      expect(lines.map((l) => l.attributes('data-test'))).toEqual(['health-certificate', 'health-drift'])
      expect(lines[0].text()).toContain('has expired')
      expect(lines[0].text()).toContain('no change can be applied')
      expect(lines[0].text()).toContain('2 more certificates')
      expect(lines[0].classes()).toContain('health-line--danger')
    })

    it("gives ACME's reason, and does not say an expired ACME certificate blocks changes", async () => {
      const w = show()
      const worst = { ...soon, kind: 'acme', state: 'expired', blocks: false, name: null, reason: 'no DNS' } as const
      noteHubHealth({ certificates: { expired: 1, soon: 0, worst } })
      await w.vm.$nextTick()
      expect(w.text()).toContain('one of your listeners')
      expect(w.text()).not.toContain('no change can be applied')
      const reason = w.get('[data-test="health-certificate-reason"]')
      expect(reason.text()).toContain('no DNS')
      expect(reason.attributes('aria-live')).toBe('off')
    })

    it('takes the status of an older hub', () => {
      noteHubHealth({ shoes: DOWN, certificates: undefined })
      expect(show().find('[data-test="health-certificate"]').exists()).toBe(false)
    })
  })
})
