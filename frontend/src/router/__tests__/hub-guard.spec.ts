import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('../../lib/runtime-config', () => ({
  getRuntimeConfig: () => ({ mode: 'hub' }),
  getRuntimeApiUrl: () => '',
}))

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status })
}

const fetchMock = vi.fn()
const meOk = () => json(200, { username: 'admin' })
const me401 = () => json(401, { message: 'Not signed in' })

async function load() {
  vi.resetModules()
  setActivePinia(createPinia())
  return (await import('../index')).default
}

beforeEach(() => {
  vi.stubEnv('VITE_MOCK', 'false')
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  window.history.replaceState({}, '', '/')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('hub guard', () => {
  it('sends signed-out users to login with redirect', async () => {
    fetchMock.mockResolvedValue(me401())
    const router = await load()
    await router.push('/settings')
    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.redirect).toBe('/settings')
  })

  it('never visits welcome or unlock', async () => {
    fetchMock.mockResolvedValue(me401())
    const router = await load()
    const visited: string[] = []
    router.afterEach((to) => visited.push(String(to.name)))
    await router.push('/')
    await router.push('/settings')
    await router.push('/unlock')
    expect(visited).not.toContain('welcome')
    expect(visited).not.toContain('unlock')
  })

  it('signed-in users reach settings and are bounced off login to redirect', async () => {
    fetchMock.mockResolvedValue(meOk())
    const router = await load()
    await router.push('/settings')
    expect(router.currentRoute.value.name).toBe('settings')
    await router.push({ name: 'login', query: { redirect: '/settings' } })
    expect(router.currentRoute.value.name).toBe('settings')
    await router.push('/login')
    expect(router.currentRoute.value.name).toBe('dashboard')
  })

  it('refreshes once per page load', async () => {
    fetchMock.mockResolvedValue(meOk())
    const router = await load()
    await router.push('/settings')
    await router.push('/')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('hub session expiry', () => {
  it('api 401 in hub mode redirects to login', async () => {
    fetchMock.mockResolvedValueOnce(meOk())
    const router = await load()
    await router.push('/settings')
    const { useApi, ApiRequestError } = await import('../../composables/useApi')
    fetchMock.mockResolvedValueOnce(json(401, { message: 'Not signed in' })) // the REST call
    fetchMock.mockResolvedValueOnce(me401()) // the session check
    await expect(useApi().fetchVersion()).rejects.toBeInstanceOf(ApiRequestError)
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('login'))
    expect(router.currentRoute.value.query.redirect).toBe('/settings')
  })

  it('api 401 with a still-valid session does not redirect', async () => {
    fetchMock.mockResolvedValueOnce(meOk())
    const router = await load()
    await router.push('/settings')
    const { useApi } = await import('../../composables/useApi')
    fetchMock.mockResolvedValueOnce(json(401, { message: 'x' }))
    fetchMock.mockResolvedValueOnce(meOk())
    await expect(useApi().fetchVersion()).rejects.toThrow()
    await new Promise((r) => setTimeout(r, 10))
    expect(router.currentRoute.value.name).toBe('settings')
  })

  describe('streams', () => {
    class FakeWS {
      static last: FakeWS | undefined
      onopen: (() => void) | null = null
      onclose: (() => void) | null = null
      onerror: (() => void) | null = null
      onmessage: ((e: { data: string }) => void) | null = null
      url: string
      constructor(url: string) {
        this.url = url
        FakeWS.last = this
      }
      close() {}
    }

    async function startStream() {
      fetchMock.mockResolvedValueOnce(meOk())
      const router = await load()
      await router.push('/settings')
      const { useStream } = await import('../../composables/useStream')
      const scope = effectScope()
      const stream = scope.run(() =>
        useStream({ key: 'k', path: '/traffic', initial: () => 0, reduce: (s: number) => s }),
      )!
      await vi.waitFor(() => expect(FakeWS.last?.onopen).toBeTypeOf('function'))
      FakeWS.last!.onopen!()
      return { router, scope, stream }
    }

    beforeEach(() => {
      FakeWS.last = undefined
      vi.stubGlobal('WebSocket', FakeWS)
    })

    it('stream close with expired session stops reconnecting', async () => {
      const { router, scope, stream } = await startStream()
      vi.useFakeTimers()
      fetchMock.mockResolvedValueOnce(me401())
      FakeWS.last!.onclose!()
      await vi.waitFor(() => expect(stream.status.value).toBe('error'))
      expect(vi.getTimerCount()).toBe(0)
      vi.useRealTimers()
      await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('login'))
      expect(router.currentRoute.value.query.redirect).toBe('/settings')
      scope.stop()
    })

    it('stream close with unreachable hub keeps reconnecting', async () => {
      const { scope, stream } = await startStream()
      vi.useFakeTimers()
      fetchMock.mockRejectedValueOnce(new TypeError('network'))
      FakeWS.last!.onclose!()
      // Reconnecting from the moment the socket closes; the retry timer follows
      // once the session check fails.
      expect(stream.status.value).toBe('reconnecting')
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
      expect(stream.status.value).toBe('reconnecting')
      vi.useRealTimers()
      scope.stop()
    })
  })
})
