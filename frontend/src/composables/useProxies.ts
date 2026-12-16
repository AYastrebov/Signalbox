import { shallowRef, onScopeDispose } from 'vue'
import type { GroupProxy, Proxy } from '../types/api'
import { isGroup, isRelay } from '../types/api'
import { useApi, ApiRequestError } from './useApi'
import { createLimiter } from '../lib/limit'
import { defaultDirects } from '../utils/direct-routes'
import { t } from '../i18n'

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

/**
 * A manual test result plus the history sample it lines up with. Once
 * polling brings a newer sample (an automatic URL-test probe, say), the
 * history is more current and wins.
 */
export interface ManualResult {
  result: ProbeResult
  /** `time` of the newest history sample when the result was recorded. */
  seen: string
}

// One limiter for the whole panel, so two views can't double the load.
const limiter = createLimiter(PROBE_CONCURRENCY)
export const probeLimiter = limiter

class Cancelled extends Error {}

function toProbeResult(e: unknown): ProbeResult {
  if (e instanceof ApiRequestError && e.status === 504) return { kind: 'timeout' }
  return { kind: 'failed', message: (e as Error).message || 'failed' }
}

/**
 * /proxies with visibility-aware polling, optimistic selector switching and
 * latency tests.
 */
export function useProxies() {
  const api = useApi()
  const proxies = shallowRef<Record<string, Proxy> | null>(null)
  const error = shallowRef<string | null>(null)
  /** Names with a latency test in flight (any number of owning operations). */
  const testing = shallowRef<ReadonlySet<string>>(new Set())
  /** The last manual test result per name. */
  const results = shallowRef<ReadonlyMap<string, ManualResult>>(new Map())
  /** Per-group errors from switching or group tests. */
  const groupErrors = shallowRef<ReadonlyMap<string, string>>(new Map())
  /** Groups with a switch in flight; their members can't be picked meanwhile. */
  const switching = shallowRef<ReadonlySet<string>>(new Set())
  /** Selections in flight: group → member chosen, kept over polls until settled. */
  const pending = new Map<string, string>()
  /** How many operations are testing each name (two group tests can share an exit). */
  const testCount = new Map<string, number>()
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

  function setSwitching(group: string, on: boolean) {
    const next = new Set(switching.value)
    if (on) next.add(group)
    else next.delete(group)
    switching.value = next
  }

  /**
   * Switch a selector. The new member shows at once and rolls back if shoes
   * refuses; the error is kept per group. One switch per group at a time, so
   * a late failure can't roll back over a later success. Only new
   * connections follow.
   */
  async function select(group: string, member: string): Promise<boolean> {
    const g = proxies.value?.[group]
    if (!g || !isGroup(g) || g.type !== 'Selector' || g.now === member || pending.has(group)) return false
    const previous = g.now
    pending.set(group, member)
    setSwitching(group, true)
    patch(group, { ...g, now: member })
    setGroupError(group, null)
    try {
      await api.selectProxy(group, member)
      return true
    } catch (e) {
      const current = proxies.value?.[group]
      if (current && isGroup(current)) patch(group, { ...current, now: previous })
      setGroupError(group, t('exits.errors.switchFailed', { member, message: (e as Error).message }))
      return false
    } finally {
      pending.delete(group)
      if (!disposed) setSwitching(group, false)
    }
  }

  function mark(names: string[], on: boolean) {
    for (const n of names) {
      const c = (testCount.get(n) ?? 0) + (on ? 1 : -1)
      if (c > 0) testCount.set(n, c)
      else testCount.delete(n)
    }
    testing.value = new Set(testCount.keys())
  }

  function newestSample(name: string): string {
    return proxies.value?.[name]?.history.at(-1)?.time ?? ''
  }

  /** Record results against the history as it stands now (call after refreshing). */
  function record(entries: Array<[string, ProbeResult]>) {
    const next = new Map(results.value)
    for (const [n, result] of entries) next.set(n, { result, seen: newestSample(n) })
    results.value = next
  }

  /** Run on the shared limiter, unless this view is gone by the time a slot frees up. */
  function scheduled<T>(task: () => Promise<T>, weight = 1): Promise<T> {
    return limiter.run(() => (disposed ? Promise.reject(new Cancelled()) : task()), weight)
  }

  async function probeOne(name: string, url: string): Promise<ProbeResult> {
    try {
      const r = await scheduled(() => api.testDelay(name, url, PROBE_TIMEOUT_MS))
      return { kind: 'ok', delay: r.delay }
    } catch (e) {
      if (e instanceof Cancelled) throw e
      return toProbeResult(e)
    }
  }

  /** GET /proxies/:name/delay through the shared limiter. */
  async function test(name: string, url: string): Promise<ProbeResult | null> {
    mark([name], true)
    try {
      const result = await probeOne(name, url)
      if (disposed) return result
      // The probe added a history sample; pick it up before recording.
      try {
        patch(name, await api.fetchProxy(name))
      } catch {
        // The next poll will catch up.
      }
      record([[name, result]])
      return result
    } catch (e) {
      if (e instanceof Cancelled) return null
      throw e
    } finally {
      if (!disposed) mark([name], false)
    }
  }

  /**
   * Test a whole group. shoes probes a group's members concurrently, so a
   * group test takes one limiter slot per member. Groups bigger than the
   * panel's cap are probed member by member instead, so the cap holds.
   * Members missing from shoes' answer failed; a group shoes won't probe
   * (over 1024 members) gets its message as a group error.
   */
  async function testGroup(group: string, url: string): Promise<void> {
    const g = proxies.value?.[group]
    if (!g || !isGroup(g)) return
    const members = (g as GroupProxy).all
    mark([group, ...members], true)
    setGroupError(group, null)
    try {
      let entries: Array<[string, ProbeResult]>
      if (members.length <= PROBE_CONCURRENCY) {
        const r = await scheduled(() => api.testGroupDelay(group, url, PROBE_TIMEOUT_MS), members.length)
        entries = members.map((m): [string, ProbeResult] =>
          typeof r[m] === 'number' ? [m, { kind: 'ok', delay: r[m] }] : [m, { kind: 'failed', message: 'no answer' }],
        )
      } else {
        entries = await Promise.all(members.map(async (m): Promise<[string, ProbeResult]> => [m, await probeOne(m, url)]))
      }
      if (disposed) return
      await load()
      record(entries)
    } catch (e) {
      if (e instanceof Cancelled || disposed) return
      setGroupError(group, t('exits.errors.groupTestFailed', { message: (e as Error).message }))
      await load()
    } finally {
      if (!disposed) mark([group, ...members], false)
    }
  }

  const testingAll = shallowRef(false)
  /**
   * Every server and chain once, on `url`, and each URL test on its own address too, so it picks
   * again. A member a URL test covers on that same address isn't probed twice. A group inside
   * another is probed as that member too, except one of a single server: its latency is the server's.
   */
  async function testAll(url: string): Promise<void> {
    if (!proxies.value || testingAll.value) return
    testingAll.value = true
    const defaults = defaultDirects(proxies.value)
    const all = Object.values(proxies.value)
    const tests = all.filter((p): p is GroupProxy => isGroup(p) && p.type === 'URLTest')
    const covered = new Set(tests.filter((g) => g.testUrl === url).flatMap((g) => g.all))
    const held = new Set(all.flatMap((p) => (isGroup(p) ? p.all : [])))
    const isServer = (name: string) => !isGroup(proxies.value![name]) && !isRelay(proxies.value![name])
    const worth = (p: Proxy) =>
      isGroup(p) ? held.has(p.name) && !(p.type === 'LoadBalance' && p.all.length === 1 && isServer(p.all[0])) : p.type !== 'Reject' && !defaults.has(p.name)
    const one = all.filter((p) => !covered.has(p.name) && worth(p))
    try {
      await Promise.all([...one.map((p) => test(p.name, url)), ...tests.map((g) => testGroup(g.name, g.testUrl ?? url))])
    } finally {
      if (!disposed) testingAll.value = false
    }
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

  return { proxies, error, testing, results, groupErrors, switching, load, select, test, testGroup, testAll, testingAll }
}
