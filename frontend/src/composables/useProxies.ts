import { shallowRef, onScopeDispose } from 'vue'
import type { GroupProxy, Proxy } from '../types/api'
import { isGroup } from '../types/api'
import { useApi, ApiRequestError } from './useApi'
import { createLimiter } from '../lib/limit'

/** How often /proxies is refetched while the page is visible. */
export const POLL_MS = 5000
/** shoes runs at most 16 probes at once; the panel keeps itself to half. */
export const PROBE_CONCURRENCY = 8
export const PROBE_TIMEOUT_MS = 5000

export type ProbeResult =
  | { kind: 'ok'; delay: number }
  /** 504: the probe ran out of time. */
  | { kind: 'timeout' }
  /** 503 or anything else: the request through this node failed. */
  | { kind: 'failed'; message: string }

// One limiter for the whole panel, so two views can't double the load.
const limiter = createLimiter(PROBE_CONCURRENCY)
export const probeLimiter = limiter

function toProbeResult(e: unknown): ProbeResult {
  if (e instanceof ApiRequestError && e.status === 504) return { kind: 'timeout' }
  return { kind: 'failed', message: (e as Error).message || 'failed' }
}

/**
 * /proxies with visibility-aware polling, optimistic selector switching and
 * latency tests (spec 19).
 */
export function useProxies() {
  const api = useApi()
  const proxies = shallowRef<Record<string, Proxy> | null>(null)
  const error = shallowRef<string | null>(null)
  /** Names with a latency test in flight. */
  const testing = shallowRef<ReadonlySet<string>>(new Set())
  /** The last manual test result per name, until the next one. */
  const results = shallowRef<ReadonlyMap<string, ProbeResult>>(new Map())
  /** Per-group errors from switching or group tests. */
  const groupErrors = shallowRef<ReadonlyMap<string, string>>(new Map())
  /** Selections in flight: group → member chosen, kept over polls until settled. */
  const pending = new Map<string, string>()
  let disposed = false

  function withPending(list: Record<string, Proxy>): Record<string, Proxy> {
    if (pending.size === 0) return list
    const out = { ...list }
    for (const [group, member] of pending) {
      const g = out[group]
      if (g && isGroup(g)) out[group] = { ...g, now: member }
    }
    return out
  }

  async function load() {
    try {
      const list = await api.fetchProxies()
      if (disposed) return
      proxies.value = withPending(list)
      error.value = null
    } catch (e) {
      if (!disposed) error.value = (e as Error).message
    }
  }

  function setGroupError(group: string, message: string | null) {
    const next = new Map(groupErrors.value)
    if (message) next.set(group, message)
    else next.delete(group)
    groupErrors.value = next
  }

  function patch(name: string, p: Proxy) {
    if (!proxies.value) return
    proxies.value = { ...proxies.value, [name]: p }
  }

  /**
   * Switch a selector. The new member shows at once and rolls back if shoes
   * refuses; the error is kept per group. Only new connections follow.
   */
  async function select(group: string, member: string): Promise<boolean> {
    const g = proxies.value?.[group]
    if (!g || !isGroup(g) || g.type !== 'Selector' || g.now === member) return false
    const previous = g.now
    pending.set(group, member)
    patch(group, { ...g, now: member })
    setGroupError(group, null)
    try {
      await api.selectProxy(group, member)
      return true
    } catch (e) {
      const current = proxies.value?.[group]
      if (current && isGroup(current)) patch(group, { ...current, now: previous })
      setGroupError(group, `Couldn't switch to ${member}: ${(e as Error).message}`)
      return false
    } finally {
      pending.delete(group)
    }
  }

  function mark(names: string[], on: boolean) {
    const next = new Set(testing.value)
    for (const n of names) (on ? next.add(n) : next.delete(n))
    testing.value = next
  }

  function record(entries: Array<[string, ProbeResult]>) {
    const next = new Map(results.value)
    for (const [n, r] of entries) next.set(n, r)
    results.value = next
  }

  /** GET /proxies/:name/delay through the shared limiter. */
  async function test(name: string, url: string): Promise<ProbeResult> {
    mark([name], true)
    let result: ProbeResult
    try {
      const r = await limiter.run(() => api.testDelay(name, url, PROBE_TIMEOUT_MS))
      result = { kind: 'ok', delay: r.delay }
    } catch (e) {
      result = toProbeResult(e)
    }
    if (disposed) return result
    record([[name, result]])
    mark([name], false)
    // The probe added a history sample; pick it up.
    try {
      patch(name, await api.fetchProxy(name))
    } catch {
      // The next poll will catch up.
    }
    return result
  }

  /**
   * GET /group/:name/delay. Members missing from the answer failed. A group
   * shoes won't probe (over 1024 members) gets its message as a group error.
   */
  async function testGroup(group: string, url: string): Promise<void> {
    const g = proxies.value?.[group]
    if (!g || !isGroup(g)) return
    const members = (g as GroupProxy).all
    mark([group, ...members], true)
    setGroupError(group, null)
    try {
      const r = await limiter.run(() => api.testGroupDelay(group, url, PROBE_TIMEOUT_MS))
      if (disposed) return
      record(
        members.map((m): [string, ProbeResult] =>
          typeof r[m] === 'number' ? [m, { kind: 'ok', delay: r[m] }] : [m, { kind: 'failed', message: 'no answer' }],
        ),
      )
    } catch (e) {
      if (!disposed) setGroupError(group, `Group test failed: ${(e as Error).message}`)
    }
    if (disposed) return
    mark([group, ...members], false)
    await load()
  }

  // Poll while the page is visible; a hidden tab costs nothing.
  let timer: ReturnType<typeof setInterval> | null = null
  function start() {
    if (timer || disposed) return
    timer = setInterval(() => void load(), POLL_MS)
  }
  function stop() {
    if (timer) clearInterval(timer)
    timer = null
  }
  function onVisibility() {
    if (document.visibilityState === 'hidden') stop()
    else {
      void load()
      start()
    }
  }

  document.addEventListener('visibilitychange', onVisibility)
  void load()
  if (document.visibilityState !== 'hidden') start()

  onScopeDispose(() => {
    disposed = true
    stop()
    document.removeEventListener('visibilitychange', onVisibility)
  })

  return { proxies, error, testing, results, groupErrors, load, select, test, testGroup }
}
