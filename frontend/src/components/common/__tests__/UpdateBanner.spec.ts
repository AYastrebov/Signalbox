import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'

const mode = vi.hoisted(() => ({ value: 'hub' as 'hub' | 'direct' }))
vi.mock('../../../lib/runtime-config', () => ({ getRuntimeConfig: () => ({ mode: mode.value }), getRuntimeApiUrl: () => '' }))
const router = vi.hoisted(() => ({ resolve: vi.fn((to: string) => ({ href: `/panel${to}` })) }))
vi.mock('vue-router', () => ({ useRouter: () => router }))

import UpdateBanner from '../UpdateBanner.vue'
import { chunkFailed, offerReload, resetAppUpdate } from '../../../lib/app-update'

beforeEach(() => {
  mode.value = 'hub'
  resetAppUpdate()
  vi.stubEnv('VITE_MOCK', 'false')
})
enableAutoUnmount(afterEach)
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('UpdateBanner', () => {
  it('keeps an empty polite live region until a reload is offered', async () => {
    const w = mount(UpdateBanner)
    const region = w.get('[role="status"]')
    expect(region.attributes('aria-live')).toBe('polite')
    expect(w.find('[data-test="update-banner"]').exists()).toBe(false)
    offerReload()
    await flushPromises()
    expect(region.text()).toContain('shoes-admin was updated. Reload to use the new version')
    expect(w.get('[data-test="update-reload"]').element.tagName).toBe('BUTTON')
  })

  it('Reload opens the page a failed navigation was heading to, else reloads in place', async () => {
    const location = { reload: vi.fn(), assign: vi.fn() }
    vi.stubGlobal('location', location)
    const w = mount(UpdateBanner)
    offerReload()
    await flushPromises()
    await w.get('[data-test="update-reload"]').trigger('click')
    expect(location.reload).toHaveBeenCalledOnce()
    offerReload('/listeners?edit=1')
    await w.get('[data-test="update-reload"]').trigger('click')
    expect(location.assign).toHaveBeenCalledWith('/panel/listeners?edit=1')
  })

  it('Later hides it', async () => {
    const w = mount(UpdateBanner)
    offerReload()
    await flushPromises()
    await w.get('[data-test="update-later"]').trigger('click')
    expect(w.find('[data-test="update-banner"]').exists()).toBe(false)
  })

  it('says the panel was updated in direct mode', async () => {
    mode.value = 'direct'
    const w = mount(UpdateBanner)
    offerReload()
    await flushPromises()
    expect(w.text()).toContain('The panel was updated.')
  })

  it("Try again asks whether the server is back before it reloads, so the panel isn't lost", async () => {
    const location = { reload: vi.fn(), assign: vi.fn(), origin: 'http://hub' }
    vi.stubGlobal('location', location)
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    const w = mount(UpdateBanner)
    await chunkFailed('/users')
    await flushPromises()
    expect(w.get('[data-test="load-failed"]').text()).toContain("didn't load: the server didn't answer")
    expect(w.find('[data-test="update-banner"]').exists()).toBe(false)
    await w.get('[data-test="load-retry"]').trigger('click')
    await flushPromises()
    expect(w.text()).toContain("still doesn't answer")
    expect(location.assign).not.toHaveBeenCalled()
    fetchMock.mockImplementation(async () => new Response('{}', { status: 200 }))
    await w.get('[data-test="load-retry"]').trigger('click')
    await flushPromises()
    expect(location.assign).toHaveBeenCalledWith('/panel/users')
    await w.get('[data-test="load-dismiss"]').trigger('click')
    expect(w.find('[data-test="load-failed"]').exists()).toBe(false)
  })
})
