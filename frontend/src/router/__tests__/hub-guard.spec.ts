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
/** Signed out: `/auth/session` answers 200 with no username (never a 401, which the console would show). */
const signedOut = () => json(200, { username: null })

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
    fetchMock.mockResolvedValue(signedOut())
    const router = await load()
    await router.push('/settings')
    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.redirect).toBe('/settings')
  })

  it('never visits welcome or unlock', async () => {
    fetchMock.mockResolvedValue(signedOut())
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

  it('a signed-in user sent to login with an unsafe redirect lands on the dashboard', async () => {
    fetchMock.mockResolvedValue(meOk())
    const router = await load()
    for (const redirect of ['//evil.example', '/\\evil.example', 'https://evil.example/', 'javascript:alert(1)']) {
      await router.push('/settings')
      await router.push({ name: 'login', query: { redirect } })
      expect(router.currentRoute.value.name).toBe('dashboard')
    }
  })

  it('an unreachable hub at page load lands on login with the reason recorded, and the next navigation asks again', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const router = await load()
    await router.push('/settings')
    expect(router.currentRoute.value.name).toBe('login')
    const { useSessionStore } = await import('../../stores/session')
    expect(useSessionStore().unreachable).toBe(true)

    fetchMock.mockResolvedValueOnce(signedOut())
    await router.push('/')
    expect(useSessionStore().unreachable).toBe(false)
  })

  it('a sign-out the hub never answers still lands on login and stays there', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fetchMock.mockResolvedValueOnce(meOk())
    const router = await load()
    await router.push('/settings')
    const { useSessionStore } = await import('../../stores/session')
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(await useSessionStore().logout()).toBe(false)
    await router.push({ name: 'login' })
    expect(router.currentRoute.value.name).toBe('login')
    warn.mockRestore()
  })

  it('refreshes once per page load', async () => {
    fetchMock.mockResolvedValue(meOk())
    const router = await load()
    await router.push('/settings')
    await router.push('/')
    const meCalls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/auth/session'))
    expect(meCalls).toHaveLength(1)
  })
})

describe('hub feature gate', () => {
  const status = (features: string[]) => json(200, { admin_version: '1', mode: 'hub', shoes: {}, features })
  function serve(features: string[]) {
    fetchMock.mockImplementation(async (url: string) =>
      String(url).endsWith('/status') ? status(features) : meOk(),
    )
  }

  it('/config opens when the hub offers config-apply', async () => {
    serve(['controller-proxy', 'config-apply'])
    const router = await load()
    await router.push('/config')
    expect(router.currentRoute.value.name).toBe('config')
  })

  it('/listeners opens with forms-listeners and redirects home without it', async () => {
    serve(['controller-proxy', 'config-apply', 'forms-listeners'])
    let router = await load()
    await router.push('/listeners')
    expect(router.currentRoute.value.name).toBe('listeners')
    serve(['controller-proxy', 'config-apply'])
    router = await load()
    await router.push('/listeners')
    expect(router.currentRoute.value.name).toBe('dashboard')
  })

  it('/config redirects home without the feature', async () => {
    serve(['controller-proxy'])
    const router = await load()
    await router.push('/config')
    expect(router.currentRoute.value.name).toBe('dashboard')
  })
})

describe('hub session expiry', () => {
  it('api 401 in hub mode redirects to login', async () => {
    fetchMock.mockResolvedValueOnce(meOk())
    const router = await load()
    await router.push('/settings')
    const { useApi, ApiRequestError } = await import('../../composables/useApi')
    fetchMock.mockResolvedValueOnce(json(401, { message: 'Not signed in' })) // the REST call
    fetchMock.mockResolvedValueOnce(signedOut()) // the session check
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
      fetchMock.mockResolvedValueOnce(signedOut())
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
