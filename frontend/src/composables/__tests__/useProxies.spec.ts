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
    expect(s.results.value.get('b')?.result.kind).toBe('failed')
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
    expect(s.results.value.get('a')?.result).toEqual({ kind: 'ok', delay: 30 })
    expect(s.results.value.get('b')?.result.kind).toBe('failed')
    api.testGroupDelay.mockRejectedValueOnce(new ApiRequestError('group exceeds probe member limit', 400))
    await s.testGroup('sel', 'https://p')
    expect(s.groupErrors.value.get('sel')).toContain('group exceeds probe member limit')
    s.scope.stop()
  })

  it('allows one switch per group at a time', async () => {
    let fail!: (e: Error) => void
    api.selectProxy.mockImplementationOnce(() => new Promise<void>((_, reject) => (fail = reject)))
    const s = setup()
    await flushPromises()
    const first = s.select('sel', 'b')
    expect(s.switching.value.has('sel')).toBe(true)
    // A second switch while the first is in flight is refused, not raced.
    expect(await s.select('sel', 'a')).toBe(false)
    expect(api.selectProxy).toHaveBeenCalledTimes(1)
    fail(new ApiRequestError('nope', 400))
    expect(await first).toBe(false)
    expect((s.proxies.value!.sel as GroupProxy).now).toBe('a')
    expect(s.switching.value.has('sel')).toBe(false)
    s.scope.stop()
  })

  it('keeps a shared member testing until every owning test is done', async () => {
    const releases: Array<() => void> = []
    api.testGroupDelay.mockImplementation(() => new Promise((r) => releases.push(() => r({ a: 1, b: 2 }))))
    const s = setup()
    await flushPromises()
    const one = s.testGroup('sel', 'https://p')
    const two = s.testGroup('fast', 'https://p')
    await flushPromises()
    expect(s.testing.value.has('a')).toBe(true)
    releases[0]()
    await one
    // The other group test still owns "a".
    expect(s.testing.value.has('a')).toBe(true)
    releases[1]()
    await two
    expect(s.testing.value.has('a')).toBe(false)
    s.scope.stop()
  })

  it('a group test takes one slot per member; bigger groups go member by member', async () => {
    const big = group('big', 'LoadBalance', Array.from({ length: 12 }, (_, i) => `m${i}`))
    api.fetchProxies.mockImplementation(async () => ({ ...list(), big }))
    let inFlight = 0
    let peak = 0
    api.testDelay.mockImplementation(async () => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise((r) => setTimeout(r, 10))
      inFlight--
      return { delay: 5 }
    })
    const s = setup()
    await flushPromises()
    const done = s.testGroup('big', 'https://p')
    await vi.advanceTimersByTimeAsync(200)
    await done
    expect(api.testGroupDelay).not.toHaveBeenCalled()
    expect(api.testDelay).toHaveBeenCalledTimes(12)
    expect(peak).toBe(PROBE_CONCURRENCY)
    expect(s.results.value.get('m11')?.result).toEqual({ kind: 'ok', delay: 5 })
    s.scope.stop()
  })

  it('drops queued tests when the view goes away', async () => {
    const releases: Array<() => void> = []
    api.testDelay.mockImplementation(() => new Promise((r) => releases.push(() => r({ delay: 1 }))))
    const s = setup()
    await flushPromises()
    const all = Array.from({ length: PROBE_CONCURRENCY + 4 }, (_, i) => s.test(`n${i}`, 'https://p'))
    await flushPromises()
    expect(api.testDelay).toHaveBeenCalledTimes(PROBE_CONCURRENCY)
    s.scope.stop()
    while (releases.length) {
      releases.shift()!()
      await flushPromises()
    }
    await Promise.all(all)
    // The queued four never reached the controller.
    expect(api.testDelay).toHaveBeenCalledTimes(PROBE_CONCURRENCY)
  })

  it('tests everything once, and each URL test on its own address as well', async () => {
    const url = 'https://probe.test/'
    api.fetchProxies.mockImplementation(async () => ({
      a: leaf('a'),
      b: leaf('b'),
      'client-4-1': { ...leaf('client-4-1'), type: 'Direct' },
      DIRECT: { ...leaf('DIRECT'), type: 'Direct' },
      REJECT: { ...leaf('REJECT'), type: 'Reject' },
      sel: group('sel', 'Selector', ['a', 'b'], 'a'),
      same: { ...group('same', 'URLTest', ['b'], 'b'), testUrl: url },
      other: { ...group('other', 'URLTest', ['a'], 'a'), testUrl: 'https://other.test/' },
    }))
    api.testDelay.mockResolvedValue({ delay: 5 })
    api.testGroupDelay.mockImplementation(async (g: string) => (g === 'same' ? { b: 5 } : { a: 5 }))
    const s = setup()
    await flushPromises()
    const done = s.testAll(url)
    expect(s.testingAll.value).toBe(true)
    // A second press while it runs starts nothing.
    await s.testAll(url)
    await done
    expect(s.testingAll.value).toBe(false)
    // Not a listener's default route (DIRECT by another name), Blocked, nor a member `same` covers.
    expect(api.testDelay.mock.calls.map((c) => c.slice(0, 2))).toEqual([['a', url], ['DIRECT', url]])
    expect(api.testGroupDelay.mock.calls.map((c) => c.slice(0, 2))).toEqual([['same', url], ['other', 'https://other.test/']])
    s.scope.stop()
  })

  it('tests a group another one holds as its member, unless it is one server', async () => {
    const url = 'https://probe.test/'
    api.fetchProxies.mockImplementation(async () => ({
      a: leaf('a'),
      b: leaf('b'),
      pool: group('pool', 'LoadBalance', ['a', 'b']),
      one: group('one', 'LoadBalance', ['a']),
      alone: group('alone', 'LoadBalance', ['a', 'b']),
      sel: group('sel', 'Selector', ['pool', 'one'], 'pool'),
    }))
    api.testDelay.mockResolvedValue({ delay: 5 })
    const s = setup()
    await flushPromises()
    await s.testAll(url)
    expect(api.testDelay.mock.calls.map((c) => c[0])).toEqual(['a', 'b', 'pool'])
    s.scope.stop()
  })
})
