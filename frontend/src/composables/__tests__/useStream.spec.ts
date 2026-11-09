import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, type EffectScope } from 'vue'

vi.mock('../../router', () => ({ default: { push: vi.fn(), currentRoute: { value: { fullPath: '/' } } } }))
const appMode = vi.hoisted(() => ({ value: 'direct' as 'direct' | 'hub' }))
vi.mock('../../lib/app-mode', () => ({ getAppMode: () => appMode.value, hubApiBase: () => '/api/v1' }))
const session = vi.hoisted(() => ({ confirmSignedOut: (): Promise<boolean> => Promise.resolve(false) }))
vi.mock('../../lib/session-expiry', () => ({ confirmSignedOut: () => session.confirmSignedOut() }))
// A reactive stand-in for the server store; the module is re-created per test.
vi.mock('../../stores/server', async () => {
  const { reactive } = await import('vue')
  const store = reactive({
    activeServerId: 'a',
    activeServer: { url: 'http://ctl:9090', token: 'good' } as { url: string; token: string } | null,
    getResolvedToken: async () => store.activeServer?.token ?? null,
    getResolvedUrl: () => store.activeServer?.url ?? null,
  })
  return { useServerStore: () => store, AuthLockedError: class extends Error {} }
})

class FakeSocket {
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event?: unknown) => void) | null = null
  onerror: (() => void) | null = null
  closed = false
  path: string
  constructor(path: string) {
    this.path = path
  }
  open() {
    this.onopen?.()
  }
  emit(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }
  /** The peer went away (or the upgrade was refused). */
  drop() {
    this.closed = true
    this.onclose?.()
  }
  /** The peer closed with a WebSocket close code. */
  dropWith(code: number) {
    this.closed = true
    this.onclose?.({ code })
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.onclose?.()
  }
}

type StreamModule = typeof import('../useStream')
type StreamsModule = typeof import('../streams')

let mod: StreamModule
let streams: StreamsModule
let store: { activeServerId: string; activeServer: { url: string; token: string } | null }
let sockets: FakeSocket[]
let opened: number[]
let scopes: EffectScope[]
let fetchMock: ReturnType<typeof vi.fn>

const def = {
  key: 'test',
  path: '/test',
  initial: () => [] as number[],
  reduce: (s: number[], f: number) => [...s, f],
}

/** Subscribe inside its own scope, so a test can dispose one consumer. */
function subscribe<T>(fn: () => T): { value: T; scope: EffectScope } {
  const scope = effectScope()
  scopes.push(scope)
  return { value: scope.run(fn)!, scope }
}

const flush = () => vi.advanceTimersByTimeAsync(0)
const last = () => sockets[sockets.length - 1]

beforeEach(async () => {
  vi.useFakeTimers()
  vi.stubEnv('VITE_MOCK', 'false')
  vi.resetModules()
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ version: 'shoes 0.3.7' }), { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  mod = await import('../useStream')
  streams = await import('../streams')
  store = (await import('../../stores/server')).useServerStore() as unknown as typeof store
  // The mocked module outlives resetModules; put the entry back.
  store.activeServerId = 'a'
  store.activeServer = { url: 'http://ctl:9090', token: 'good' }
  await nextTick()
  sockets = []
  opened = []
  scopes = []
  mod.setSocketFactory(async (path) => {
    opened.push(Date.now())
    const s = new FakeSocket(path)
    sockets.push(s)
    return s
  })
})

afterEach(() => {
  appMode.value = 'direct'
  session.confirmSignedOut = () => Promise.resolve(false)
  scopes.forEach((s) => s.stop())
  mod.setSocketFactory(null)
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('useStream', () => {
  it('shares one socket between consumers and closes it with the last one', async () => {
    const a = subscribe(() => mod.useStream(def))
    const b = subscribe(() => mod.useStream(def))
    await flush()
    expect(sockets).toHaveLength(1)
    expect(a.value.state).toBe(b.value.state)

    last().open()
    last().emit(7)
    expect(b.value.state.value).toEqual([7])
    expect(a.value.connected.value).toBe(true)

    a.scope.stop()
    expect(sockets[0].closed).toBe(false)
    b.scope.stop()
    expect(sockets[0].closed).toBe(true)
    expect(b.value.status.value).toBe('idle')
  })

  it('backs off 1/2/5/10/30/30 s while the controller stays unreachable', async () => {
    subscribe(() => mod.useStream(def))
    await flush()
    const gaps: number[] = []
    for (let i = 0; i < 6; i++) {
      const t0 = Date.now()
      last().drop()
      await flush() // let the auth probe settle before the timer is armed
      await vi.advanceTimersToNextTimerAsync()
      await flush()
      gaps.push(opened[opened.length - 1] - t0)
    }
    expect(gaps).toEqual([1000, 2000, 5000, 10000, 30000, 30000])
  })

  it('resets the backoff once a socket opens', async () => {
    const { value } = subscribe(() => mod.useStream(def))
    await flush()
    last().drop()
    await vi.advanceTimersByTimeAsync(1000)
    last().drop()
    await vi.advanceTimersByTimeAsync(2000)
    last().open()
    expect(value.status.value).toBe('open')
    const before = sockets.length
    last().drop()
    expect(value.status.value).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(1000)
    expect(sockets).toHaveLength(before + 1)
  })

  it('retargets on a server change: drops state, reconnects, ignores the old socket', async () => {
    const { value } = subscribe(() => mod.useStream(def))
    await flush()
    const old = last()
    old.open()
    old.emit(1)
    expect(value.state.value).toEqual([1])

    store.activeServerId = 'b'
    store.activeServer = { url: 'http://other:9090', token: 'x' }
    await nextTick()
    await flush()

    expect(old.closed).toBe(true)
    expect(sockets).toHaveLength(2)
    expect(value.state.value).toEqual([])
    // A frame from the superseded socket must not leak into the new server's state.
    old.emit(99)
    old.onclose?.()
    expect(value.state.value).toEqual([])
    expect(value.status.value).toBe('connecting')

    last().open()
    last().emit(2)
    expect(value.state.value).toEqual([2])
  })

  it('stops retrying on a wrong secret and resumes when the entry changes', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 }))
    const { value } = subscribe(() => mod.useStream(def))
    await flush()
    for (let i = 0; i < mod.AUTH_PROBE_AFTER; i++) {
      last().drop()
      await vi.advanceTimersByTimeAsync(10_000)
    }
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('http://ctl:9090/version')
    expect(init.headers).toEqual({ Authorization: 'Bearer good' })
    expect(value.status.value).toBe('error')
    expect(value.error.value).toBe('Wrong secret.')

    const count = sockets.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sockets).toHaveLength(count)

    store.activeServer = { url: 'http://ctl:9090', token: 'fixed' }
    await nextTick()
    await flush()
    expect(sockets).toHaveLength(count + 1)
    expect(value.error.value).toBeNull()
    last().open()
    expect(value.status.value).toBe('open')
  })

  it('stops on close code 1009 (frame over the 32 MiB limit) instead of retrying', async () => {
    const { value } = subscribe(() => mod.useStream(def))
    await flush()
    last().open()
    last().dropWith(mod.CLOSE_MESSAGE_TOO_BIG)
    expect(value.status.value).toBe('error')
    expect(value.error.value).toContain('32 MiB')
    const count = sockets.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sockets).toHaveLength(count)
  })

  it('hub mode: watches no server registry, so a store change never retargets', async () => {
    appMode.value = 'hub'
    const { value } = subscribe(() => mod.useStream(def))
    await flush()
    last().open()
    last().emit(1)

    store.activeServerId = 'b'
    store.activeServer = { url: 'http://other:9090', token: 'x' }
    await nextTick()
    await flush()

    expect(sockets).toHaveLength(1)
    expect(sockets[0].closed).toBe(false)
    expect(value.state.value).toEqual([1])
  })

  it('hub mode: shows reconnecting while the session check is still pending', async () => {
    appMode.value = 'hub'
    let release!: (signedOut: boolean) => void
    session.confirmSignedOut = () => new Promise<boolean>((r) => (release = r))
    const { value } = subscribe(() => mod.useStream(def))
    await flush()
    last().open()
    expect(value.status.value).toBe('open')
    last().drop()
    // The session check hasn't answered, but the socket is gone: not Live.
    expect(value.status.value).toBe('reconnecting')
    release(false)
    await flush()
    expect(value.status.value).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(1000)
    expect(sockets).toHaveLength(2)
  })

  it('remembers an auth stop when nobody is subscribed, until the entry changes', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 }))
    const first = subscribe(() => mod.useStream(def))
    await flush()
    for (let i = 0; i < mod.AUTH_PROBE_AFTER; i++) {
      last().drop()
      await vi.advanceTimersByTimeAsync(10_000)
    }
    expect(first.value.status.value).toBe('error')
    first.scope.stop()
    const count = sockets.length

    // Leaving and coming back doesn't retry the same secret.
    const again = subscribe(() => mod.useStream(def))
    await flush()
    expect(sockets).toHaveLength(count)
    expect(again.value.status.value).toBe('error')
    expect(again.value.error.value).toBe('Wrong secret.')
    again.scope.stop()

    // Editing the entry while nobody is subscribed clears the stop.
    store.activeServer = { url: 'http://ctl:9090', token: 'fixed' }
    await nextTick()
    subscribe(() => mod.useStream(def))
    await flush()
    expect(sockets).toHaveLength(count + 1)
  })

  it('keeps backing off when the probe says the controller is fine or unreachable', async () => {
    fetchMock.mockImplementation(async () => Promise.reject(new TypeError('Failed to fetch')))
    const { value } = subscribe(() => mod.useStream(def))
    await flush()
    for (let i = 0; i < mod.AUTH_PROBE_AFTER + 1; i++) {
      last().drop()
      await vi.advanceTimersByTimeAsync(30_000)
    }
    expect(value.status.value).toBe('reconnecting')
    expect(sockets).toHaveLength(mod.AUTH_PROBE_AFTER + 2)
  })
})

describe('useStreamHealth', () => {
  it('goes live, reconnecting, offline after 30 s, and live again', async () => {
    const { value: health } = subscribe(() => mod.useStreamHealth())
    expect(health.health.value).toBe('idle')
    subscribe(() => mod.useStream(def))
    await flush()
    expect(health.health.value).toBe('connecting')
    last().open()
    expect(health.health.value).toBe('live')

    last().drop()
    expect(health.health.value).toBe('reconnecting')
    for (let t = 0; t < mod.OFFLINE_AFTER_MS; t += 1000) {
      await vi.advanceTimersByTimeAsync(1000)
      if (!last().closed) last().drop()
    }
    expect(health.health.value).toBe('offline')

    await vi.advanceTimersByTimeAsync(30_000)
    last().open()
    expect(health.health.value).toBe('live')
  })

  it('summarises error over offline over reconnecting over connecting', () => {
    const now = 100_000
    const open = { status: 'open' as const, downSince: null }
    const recon = { status: 'reconnecting' as const, downSince: now - 1000 }
    const long = { status: 'reconnecting' as const, downSince: now - mod.OFFLINE_AFTER_MS }
    expect(mod.summariseHealth([], now)).toBe('idle')
    expect(mod.summariseHealth([open, { status: 'idle', downSince: null }], now)).toBe('live')
    expect(mod.summariseHealth([open, { status: 'connecting', downSince: null }], now)).toBe('connecting')
    expect(mod.summariseHealth([open, recon], now)).toBe('reconnecting')
    expect(mod.summariseHealth([recon, long], now)).toBe('offline')
    expect(mod.summariseHealth([long, { status: 'error', downSince: null }], now)).toBe('error')
  })
})

describe('stream reducers', () => {
  it('traffic drops the initial {0,0} frame and caps history', async () => {
    const { value } = subscribe(() => streams.useTraffic())
    await flush()
    last().open()
    last().emit({ up: 0, down: 0, upTotal: 5, downTotal: 9 })
    expect(value.state.value.history).toEqual([])
    expect(value.state.value.latest).toMatchObject({ upTotal: 5 })
    // A zero frame later on is a real idle second and is kept.
    last().emit({ up: 0, down: 0, upTotal: 5, downTotal: 9 })
    expect(value.state.value.history).toHaveLength(1)
    for (let i = 0; i < streams.TRAFFIC_HISTORY + 10; i++) last().emit({ up: i, down: i, upTotal: 0, downTotal: 0 })
    expect(value.state.value.history).toHaveLength(streams.TRAFFIC_HISTORY)
    expect(value.state.value.history.at(-1)?.up).toBe(streams.TRAFFIC_HISTORY + 9)
  })

  it('logs cap at LOG_HISTORY', async () => {
    const { value } = subscribe(() => streams.useLogs('info'))
    await flush()
    expect(last().path).toBe('/logs?level=info&format=structured')
    last().open()
    for (let i = 0; i < streams.LOG_HISTORY + 5; i++) {
      last().emit({ time: '2026-11-04T00:00:00Z', level: 'info', message: `line ${i}`, fields: [] })
    }
    expect(value.state.value).toHaveLength(streams.LOG_HISTORY)
    expect(value.state.value.at(-1)?.message).toBe(`line ${streams.LOG_HISTORY + 4}`)
  })

  it('numbers log lines across a reconnect, so a seq never repeats', async () => {
    const { value } = subscribe(() => streams.useLogs('info'))
    await flush()
    last().open()
    last().emit({ time: '2026-11-04T00:00:00Z', level: 'info', message: 'a', fields: [] })
    const before = value.state.value[0].seq
    last().drop()
    await vi.advanceTimersByTimeAsync(1000)
    last().open()
    expect(value.state.value).toHaveLength(0)
    last().emit({ time: '2026-11-04T00:00:01Z', level: 'info', message: 'b', fields: [] })
    expect(value.state.value[0].seq).toBeGreaterThan(before)
  })
})
