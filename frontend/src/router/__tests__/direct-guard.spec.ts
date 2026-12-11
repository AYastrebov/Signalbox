import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('../../lib/runtime-config', () => ({
  getRuntimeConfig: () => ({ mode: 'direct' }),
  getRuntimeApiUrl: () => '',
  getRuntimeAuthMode: () => 'none',
}))

beforeEach(() => {
  vi.stubEnv('VITE_MOCK', 'true')
  window.history.replaceState({}, '', '/')
})

describe('direct mode feature gate', () => {
  it('/config (a hub feature) redirects home', async () => {
    vi.resetModules()
    setActivePinia(createPinia())
    const router = (await import('../index')).default
    await router.push('/config')
    expect(router.currentRoute.value.name).not.toBe('config')
  })

  it('/listeners (a hub feature) redirects home', async () => {
    vi.resetModules()
    setActivePinia(createPinia())
    const router = (await import('../index')).default
    await router.push('/listeners')
    expect(router.currentRoute.value.name).not.toBe('listeners')
  })

  it('an address the panel has no page for redirects home, not to an empty page', async () => {
    vi.resetModules()
    setActivePinia(createPinia())
    const router = (await import('../index')).default
    await router.push('/traffic')
    expect(router.currentRoute.value.matched).not.toHaveLength(0)
    expect(router.currentRoute.value.path).not.toBe('/traffic')
  })
})
