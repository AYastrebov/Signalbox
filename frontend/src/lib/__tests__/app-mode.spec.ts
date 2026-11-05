import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const cfg = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
vi.mock('../runtime-config', () => ({ getRuntimeConfig: () => cfg.value }))

import { appBasePath, getAppMode, hubApiBase } from '../app-mode'

describe('app mode', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_MOCK', 'false')
    cfg.value = {}
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    document.head.querySelectorAll('base').forEach((b) => b.remove())
  })

  it('hub mode only when config says hub', () => {
    expect(getAppMode()).toBe('direct')
    cfg.value = { mode: 'direct' }
    expect(getAppMode()).toBe('direct')
    cfg.value = { mode: 'hub' }
    expect(getAppMode()).toBe('hub')
  })

  it('mock mode is always direct', () => {
    vi.stubEnv('VITE_MOCK', 'true')
    cfg.value = { mode: 'hub' }
    expect(getAppMode()).toBe('direct')
  })

  it('VITE_MOCK_HUB fakes the hub, but only together with VITE_MOCK', () => {
    vi.stubEnv('VITE_MOCK', 'true')
    vi.stubEnv('VITE_MOCK_HUB', 'true')
    expect(getAppMode()).toBe('hub')
    vi.stubEnv('VITE_MOCK', 'false')
    expect(getAppMode()).toBe('direct')
  })

  it('base path follows document.baseURI', () => {
    const base = document.createElement('base')
    base.href = '/abc123/'
    document.head.prepend(base)
    expect(appBasePath()).toBe('/abc123/')
    expect(hubApiBase()).toBe('http://localhost:3000/abc123/api/v1')
  })
})
