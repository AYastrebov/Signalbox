import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const cfg = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
vi.mock('../runtime-config', () => ({ getRuntimeConfig: () => cfg.value }))
vi.mock('../../router', () => ({ default: { push: vi.fn(), currentRoute: { value: { fullPath: '/' } } } }))
const store = vi.hoisted(() => ({
  getResolvedToken: vi.fn(),
  getResolvedUrl: vi.fn(),
}))
vi.mock('../../stores/server', () => ({
  useServerStore: () => store,
  AuthLockedError: class extends Error {},
}))

import { resolveEndpoint } from '../endpoint'

describe('resolveEndpoint', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_MOCK', 'false')
    // Each test sets the mode it needs; none inherits the previous one's.
    cfg.value = {}
    store.getResolvedToken.mockReset()
    store.getResolvedUrl.mockReset()
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    document.head.querySelectorAll('base').forEach((b) => b.remove())
  })

  it('hub mode resolves to the controller proxy with no token', async () => {
    cfg.value = { mode: 'hub' }
    const base = document.createElement('base')
    base.href = '/abc123/'
    document.head.prepend(base)
    const ep = await resolveEndpoint('x')
    expect(ep).toEqual({ base: 'http://localhost:3000/abc123/api/v1/hosts/local/controller', token: null })
    expect(store.getResolvedToken).not.toHaveBeenCalled()
  })

  it('hub mode with a <base> without a trailing slash still mounts under it', async () => {
    cfg.value = { mode: 'hub' }
    const base = document.createElement('base')
    base.href = '/abc123'
    document.head.prepend(base)
    const ep = await resolveEndpoint()
    expect(ep).toEqual({ base: 'http://localhost:3000/abc123/api/v1/hosts/local/controller', token: null })
  })

  it('starts each test in direct mode: a hub test before it leaves nothing behind', async () => {
    store.getResolvedToken.mockResolvedValue('tok')
    store.getResolvedUrl.mockReturnValue('http://10.0.0.1:9090')
    expect(await resolveEndpoint()).toEqual({ base: 'http://10.0.0.1:9090', token: 'tok' })
  })

  it('direct mode is unchanged', async () => {
    cfg.value = {}
    store.getResolvedToken.mockResolvedValue('tok')
    store.getResolvedUrl.mockReturnValue('http://10.0.0.1:9090/')
    expect(await resolveEndpoint()).toEqual({ base: 'http://10.0.0.1:9090', token: 'tok' })
  })
})
