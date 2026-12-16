import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('../../lib/runtime-config', () => ({
  getRuntimeConfig: () => ({ mode: 'hub' }),
  getRuntimeApiUrl: () => '',
}))

const fetchMock = vi.fn()
/** The hub's, as `/status` says it. */
let version = '0.3.4'

/** A fresh router (and app-update state), signed in, with a route whose chunk fails as `load` says. */
async function load(component: () => Promise<unknown>) {
  vi.resetModules()
  setActivePinia(createPinia())
  const router = (await import('../index')).default
  const update = await import('../../lib/app-update')
  router.addRoute({ path: '/broken', name: 'broken', component: component as never })
  return { router, update }
}

beforeEach(() => {
  vi.stubEnv('VITE_MOCK', 'false')
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  version = '0.3.4'
  fetchMock.mockImplementation(async (url: string) =>
    new Response(JSON.stringify(String(url).endsWith('/auth/session') ? { username: 'admin' } : { admin_version: version, features: [] }), {
      status: 200,
    }),
  )
  window.history.replaceState({}, '', '/')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('a lazy route whose chunk is gone', () => {
  it('offers the reload, aimed at the page it was opening, and stays where it was', async () => {
    const { router, update } = await load(() =>
      Promise.reject(new TypeError('Failed to fetch dynamically imported module: http://hub/x/assets/ListenersView-old.js')),
    )
    await router.push('/')
    version = '0.3.5'
    await expect(router.push('/broken?edit=1')).rejects.toThrow('dynamically imported module')
    expect(router.currentRoute.value.path).toBe('/')
    await vi.waitFor(() => expect(update.updateOffered.value).toBe(true))
    expect(update.pendingReloadTarget()).toBe('/broken?edit=1')
  })

  it('does the same after a prevented preload error, whose import resolves to nothing', async () => {
    const { router, update } = await load(() => Promise.resolve(undefined))
    await router.push('/')
    version = '0.3.5'
    await expect(router.push('/broken')).rejects.toThrow("Couldn't resolve component")
    await vi.waitFor(() => expect(update.updateOffered.value).toBe(true))
  })

  it("says the page didn't load when the hub is down, until another page opens", async () => {
    const { router, update } = await load(() => Promise.resolve(undefined))
    await router.push('/')
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(router.push('/broken')).rejects.toThrow("Couldn't resolve component")
    await vi.waitFor(() => expect(update.loadFailed.value).toBe(true))
    expect(update.updateOffered.value).toBe(false)
    await router.push('/connections')
    expect(update.loadFailed.value).toBe(false)
  })

  it('logs any other navigation error and offers nothing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { router, update } = await load(() => Promise.reject(new Error('boom')))
      await router.push('/')
      await expect(router.push('/broken')).rejects.toThrow('boom')
      expect(error).toHaveBeenCalled()
      expect(update.updateOffered.value).toBe(false)
    } finally {
      error.mockRestore()
    }
  })
})
