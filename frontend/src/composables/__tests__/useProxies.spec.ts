import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { flushPromises } from '@vue/test-utils'
import type { GroupProxy, Proxy } from '../../types/api'
import { ApiRequestError } from '../../lib/api-error'

const leaf = (name: string): Proxy => ({ name, type: 'VLESS', udp: true, alive: true, history: [] })
const group = (name: string, type: GroupProxy['type'], all: string[], now?: string): GroupProxy => ({
  name,
  type,
  all,
  now,
  udp: true,
  alive: true,
  history: [],
})

const api = vi.hoisted(() => ({
  fetchProxies: vi.fn(),
  fetchProxy: vi.fn(),
  selectProxy: vi.fn(),
  testDelay: vi.fn(),
  testGroupDelay: vi.fn(),
}))
vi.mock('../useApi', async () => ({
  useApi: () => api,
  ApiRequestError: (await import('../../lib/api-error')).ApiRequestError,
}))

import { useProxies, POLL_MS, PROBE_CONCURRENCY } from '../useProxies'

let visibility: DocumentVisibilityState = 'visible'

function list(): Record<string, Proxy> {
  return {
    a: leaf('a'),
    b: leaf('b'),
    sel: group('sel', 'Selector', ['a', 'b'], 'a'),
    fast: group('fast', 'URLTest', ['a', 'b'], 'a'),
  }
}

function setup() {
  const scope = effectScope()
  const out = scope.run(() => useProxies())!
  return { scope, ...out }
}

beforeEach(() => {
  vi.useFakeTimers()
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  for (const f of Object.values(api)) f.mockReset()
  api.fetchProxies.mockImplementation(async () => list())
  api.fetchProxy.mockImplementation(async (n: string) => list()[n])
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useProxies', () => {
  it('switches a selector optimistically', async () => {
    let release!: () => void
    api.selectProxy.mockImplementation(() => new Promise<void>((r) => (release = r)))
    const s = setup()
    await flushPromises()
    const done = s.select('sel', 'b')
    expect((s.proxies.value!.sel as GroupProxy).now).toBe('b')
    // A poll that lands mid-switch doesn't undo it.
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect((s.proxies.value!.sel as GroupProxy).now).toBe('b')
    release()
    expect(await done).toBe(true)
    expect(api.selectProxy).toHaveBeenCalledWith('sel', 'b')
    s.scope.stop()
  })

  it('rolls back a refused switch and keeps shoes’ message', async () => {
    api.selectProxy.mockRejectedValue(new ApiRequestError('member does not belong to selector', 400))
    const s = setup()
    await flushPromises()
    expect(await s.select('sel', 'b')).toBe(false)
    expect((s.proxies.value!.sel as GroupProxy).now).toBe('a')
    expect(s.groupErrors.value.get('sel')).toContain('member does not belong to selector')
    s.scope.stop()
  })

  it('never switches a URL-test group', async () => {
    const s = setup()
    await flushPromises()
    expect(await s.select('fast', 'b')).toBe(false)
    expect(api.selectProxy).not.toHaveBeenCalled()
    s.scope.stop()
  })

  it('polls while visible, stops while hidden, and refreshes on return', async () => {
    const s = setup()
    await flushPromises()
    expect(api.fetchProxies).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(api.fetchProxies).toHaveBeenCalledTimes(2)
    visibility = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(POLL_MS * 5)
    expect(api.fetchProxies).toHaveBeenCalledTimes(2)
    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(api.fetchProxies).toHaveBeenCalledTimes(3)
    s.scope.stop()
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(api.fetchProxies).toHaveBeenCalledTimes(3)
  })

  it('tells delay, timeout and failure apart', async () => {
    const s = setup()
    await flushPromises()
    api.testDelay.mockResolvedValueOnce({ delay: 42 })
    expect(await s.test('a', 'https://p')).toEqual({ kind: 'ok', delay: 42 })
    api.testDelay.mockRejectedValueOnce(new ApiRequestError('Timeout', 504))
    expect(await s.test('a', 'https://p')).toEqual({ kind: 'timeout' })
    api.testDelay.mockRejectedValueOnce(new ApiRequestError('delay test failed or unavailable', 503))
    expect(await s.test('b', 'https://p')).toEqual({ kind: 'failed', message: 'delay test failed or unavailable' })
    expect(s.results.value.get('b')?.kind).toBe('failed')
    expect(s.testing.value.size).toBe(0)
    s.scope.stop()
  })

  it(`runs at most ${PROBE_CONCURRENCY} latency tests at once`, async () => {
    const s = setup()
    await flushPromises()
    let inFlight = 0
    let peak = 0
    const releases: Array<() => void> = []
    api.testDelay.mockImplementation(
      () =>
        new Promise((resolve) => {
          inFlight++
          peak = Math.max(peak, inFlight)
          releases.push(() => {
            inFlight--
            resolve({ delay: 1 })
          })
        }),
    )
    const all = Array.from({ length: 20 }, (_, i) => s.test(`n${i}`, 'https://p'))
    await flushPromises()
    expect(inFlight).toBe(PROBE_CONCURRENCY)
    while (releases.length) {
      releases.shift()!()
      await flushPromises()
    }
    await Promise.all(all)
    expect(peak).toBe(PROBE_CONCURRENCY)
    expect(api.testDelay).toHaveBeenCalledTimes(20)
    s.scope.stop()
  })

  it('marks members missing from a group test as failed, and shows shoes’ refusal', async () => {
    const s = setup()
    await flushPromises()
    api.testGroupDelay.mockResolvedValueOnce({ a: 30 })
    await s.testGroup('sel', 'https://p')
    expect(s.results.value.get('a')).toEqual({ kind: 'ok', delay: 30 })
    expect(s.results.value.get('b')?.kind).toBe('failed')
    api.testGroupDelay.mockRejectedValueOnce(new ApiRequestError('group exceeds probe member limit', 400))
    await s.testGroup('sel', 'https://p')
    expect(s.groupErrors.value.get('sel')).toContain('group exceeds probe member limit')
    s.scope.stop()
  })
})
