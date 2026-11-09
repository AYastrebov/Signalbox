import { shallowRef, computed, watch, effectScope, onScopeDispose, type ShallowRef } from 'vue'
import { useServerStore } from '../stores/server'
import { resolveEndpoint, redirectToUnlock, AuthLockedError } from '../lib/endpoint'
import { MockWebSocket } from '../mock/server'
import { getAppMode } from '../lib/app-mode'
import { confirmSignedOut } from '../lib/session-expiry'
import { t } from '../i18n'
import { classifyResponse, TEST_TIMEOUT_MS } from '../lib/connection-test'
import { useNow } from './useNow'

const useMock = import.meta.env.VITE_MOCK === 'true'

/**
 * A controller stream (`/traffic`, `/memory`, `/connections`, `/logs`) and how
 * its frames fold into shared state. Two `useStream` calls with the same `key`
 * share one socket and one state.
 */
export interface StreamDef<F, S> {
  key: string
  /** Path plus query, e.g. `/logs?level=info`. */
  path: string
  initial: () => S
  reduce: (state: S, frame: F) => S
}

export type StreamStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'error'

/** What a channel needs from a socket. WebSocket, MockWebSocket and test fakes all fit. */
export interface Socket {
  onopen: ((event?: unknown) => void) | null
  onmessage: ((event: { data: string }) => void) | null
  onclose: ((event?: unknown) => void) | null
  onerror: ((event?: unknown) => void) | null
  close(): void
}

interface Channel<F = unknown, S = unknown> {
  def: StreamDef<F, S>
  state: ShallowRef<S>
  status: ShallowRef<StreamStatus>
  /** Why the channel stopped, when `status` is `error`. */
  error: ShallowRef<string | null>
  /** When the channel last lost its connection; null while open or idle. */
  downSince: ShallowRef<number | null>
  consumers: number
  ws: Socket | null
  timer: ReturnType<typeof setTimeout> | null
  attempts: number
  /** Consecutive sockets that closed without ever opening. */
  failedOpens: number
  /**
   * Set when the auth probe stopped the channel. Survives periods with no
   * consumers, so coming back to a view doesn't retry a known-bad secret;
   * cleared when the server entry changes.
   */
  authStop: { server: string; message: string } | null
  /** Bumped on every close so late events from an old socket are ignored. */
  generation: number
}

// Backoff between reconnect attempts. A controller restart (its listener and
// secret only change on restart) usually comes back within the first step.
export const BACKOFF_MS = [1000, 2000, 5000, 10000, 30000]
/**
 * A rejected upgrade (wrong secret, refused origin) looks like a plain close
 * in the browser. After this many closes without an open, ask /version why.
 */
export const AUTH_PROBE_AFTER = 3
/** Unreachable for this long turns the health badge from Reconnecting to Offline. */
export const OFFLINE_AFTER_MS = 30_000
/** WebSocket close code shoes uses when a frame would exceed its 32 MiB limit. */
export const CLOSE_MESSAGE_TOO_BIG = 1009

const channels = new Map<string, Channel>()
// Reactive mirror of `channels` for useStreamHealth; the Map itself isn't reactive.
const channelList = shallowRef<Channel[]>([])
let serverWatchInstalled = false

async function defaultOpenSocket(path: string): Promise<Socket> {
  if (useMock) return new MockWebSocket(`mock://${path}`)

  const { base, token } = await resolveEndpoint()
  const url = new URL(`${base.replace(/^http/, 'ws')}${path}`)
  // Browsers can't set headers on a WebSocket handshake; shoes accepts the
  // secret as ?token= on upgrades only.
  if (token) url.searchParams.set('token', token)
  // DOM handler types take an Event; the channel only reads `data` off messages.
  return new WebSocket(url.toString()) as unknown as Socket
}

let openSocket: (path: string) => Promise<Socket> = defaultOpenSocket

/** Test seam: replace how sockets are opened. Pass null to restore the default. */
export function setSocketFactory(factory: ((path: string) => Promise<Socket>) | null) {
  openSocket = factory ?? defaultOpenSocket
}

/**
 * Direct mode: after repeated failed upgrades, ask GET /version (with the
 * header) whether the secret or origin is the problem. Returns a message on
 * 401/403, or null when the cause looks like the network.
 */
async function probeAuthFailure(): Promise<string | null> {
  let res: Response
  try {
    const { base, token } = await resolveEndpoint()
    res = await fetch(`${base}/version`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
    })
  } catch {
    return null
  }
  if (res.status !== 401 && res.status !== 403) return null
  return (await classifyResponse(res, window.location.origin)).message
}

function markDown(ch: Channel) {
  if (ch.downSince.value === null) ch.downSince.value = Date.now()
  // Reconnecting from the moment the socket is gone, not only once a retry is
  // scheduled: the auth or session check in between can take a while.
  ch.status.value = 'reconnecting'
}

/** Identity of the active server entry; an edit to the URL or secret changes it. */
function serverIdentity(): string {
  if (useMock || getAppMode() === 'hub') return 'hub'
  const store = useServerStore()
  return `${store.activeServerId}|${store.activeServer?.url ?? ''}|${store.activeServer?.token ?? ''}`
}

function fail(ch: Channel, message: string) {
  ch.status.value = 'error'
  ch.error.value = message
}

function scheduleReconnect(ch: Channel) {
  if (ch.consumers === 0 || ch.timer) return
  const wait = BACKOFF_MS[Math.min(ch.attempts, BACKOFF_MS.length - 1)]
  ch.attempts++
  ch.status.value = 'reconnecting'
  ch.timer = setTimeout(() => {
    ch.timer = null
    connect(ch)
  }, wait)
}

async function connect(ch: Channel) {
  const generation = ++ch.generation
  ch.status.value = ch.attempts === 0 ? 'connecting' : 'reconnecting'

  let ws: Socket
  try {
    ws = await openSocket(ch.def.path)
  } catch (e) {
    // Failing before a socket exists (locked vault, undecryptable secret,
    // malformed URL) won't fix itself on a timer. Stop here; the server
    // watch retries when the server entry changes.
    if (e instanceof AuthLockedError) {
      fail(ch, t('errors.stream.vaultLocked'))
      redirectToUnlock()
    } else {
      fail(ch, (e as Error).message || t('errors.stream.openFailed'))
    }
    return
  }

  // A disconnect or server switch happened while we were resolving the token.
  if (generation !== ch.generation || ch.consumers === 0) {
    ws.close()
    return
  }
  ch.ws = ws
  let opened = false

  ws.onopen = () => {
    if (generation !== ch.generation) return
    // Every new socket starts a fresh session: a new subscription's first
    // traffic/memory frames can be zeros, so state from before a drop would
    // misplot. Logs have no backlog, so lines missed while down stay missed.
    ch.state.value = ch.def.initial()
    opened = true
    ch.attempts = 0
    ch.failedOpens = 0
    ch.downSince.value = null
    ch.error.value = null
    ch.status.value = 'open'
  }
  ws.onmessage = (event: { data: string }) => {
    if (generation !== ch.generation) return
    try {
      ch.state.value = ch.def.reduce(ch.state.value, JSON.parse(event.data))
    } catch {
      // One malformed frame shouldn't kill the stream.
    }
  }
  ws.onclose = (event?: unknown) => {
    if (generation !== ch.generation) return
    ch.ws = null
    markDown(ch)
    if ((event as { code?: number } | undefined)?.code === CLOSE_MESSAGE_TOO_BIG) {
      // The next snapshot would be just as big; retrying only loops.
      fail(ch, t('errors.stream.frameTooBig'))
      return
    }
    if (!opened) ch.failedOpens++
    if (useMock) {
      scheduleReconnect(ch)
      return
    }
    if (getAppMode() !== 'hub') {
      if (ch.failedOpens < AUTH_PROBE_AFTER) {
        scheduleReconnect(ch)
        return
      }
      // A wrong secret would otherwise retry forever. Stop on 401/403; the
      // server watch reconnects when the entry is edited.
      void probeAuthFailure().then((message) => {
        if (generation !== ch.generation) return
        if (message) {
          ch.authStop = { server: serverIdentity(), message }
          fail(ch, message)
        } else scheduleReconnect(ch)
      })
      return
    }
    // Hub mode: a close may mean the session expired. Retrying would only
    // hit 401 forever, so check first. If the hub is unreachable the check
    // fails too and we keep the usual backoff.
    void confirmSignedOut().then((signedOut) => {
      if (generation !== ch.generation) return
      if (signedOut) fail(ch, t('errors.stream.signedOut'))
      else scheduleReconnect(ch)
    })
  }
  ws.onerror = () => {
    ws.close()
  }
}

function disconnect(ch: Channel) {
  ch.generation++
  if (ch.timer) {
    clearTimeout(ch.timer)
    ch.timer = null
  }
  ch.ws?.close()
  ch.ws = null
  ch.attempts = 0
  ch.failedOpens = 0
  ch.downSince.value = null
  ch.error.value = null
  ch.status.value = 'idle'
}

// Retarget every live stream when the active server changes: drop the old
// server's state so its numbers never render under the new server's name.
function installServerWatch() {
  // Only direct mode has a server registry to retarget on. Hub mode always talks to the
  // hub's controller proxy (no server store, no secret in the browser), and never sets
  // an auth stop for an entry change to clear.
  if (serverWatchInstalled || useMock || getAppMode() === 'hub') return
  serverWatchInstalled = true
  const serverStore = useServerStore()
  // Detached scope: the watch must outlive whichever component happened to
  // create the first stream.
  effectScope(true).run(() => watch(
    // Editing the active server's URL or secret retargets too, not only switching.
    () => [serverStore.activeServerId, serverStore.activeServer?.url, serverStore.activeServer?.token],
    () => {
      for (const ch of channels.values()) {
        // A new entry deserves a fresh try, even for channels nobody watches now.
        ch.authStop = null
        if (ch.consumers === 0) continue
        disconnect(ch)
        ch.state.value = ch.def.initial()
        connect(ch)
      }
    },
  ))
}

/**
 * Subscribe to a controller stream. Opens the socket on the first consumer,
 * closes it when the last one's scope is disposed, and reconnects with
 * backoff in between.
 */
export function useStream<F, S>(def: StreamDef<F, S>) {
  let ch = channels.get(def.key) as Channel<F, S> | undefined
  if (!ch) {
    ch = {
      def,
      state: shallowRef(def.initial()) as ShallowRef<S>,
      status: shallowRef<StreamStatus>('idle'),
      error: shallowRef<string | null>(null),
      downSince: shallowRef<number | null>(null),
      consumers: 0,
      ws: null,
      timer: null,
      attempts: 0,
      failedOpens: 0,
      authStop: null,
      generation: 0,
    }
    channels.set(def.key, ch as Channel)
    channelList.value = [...channels.values()]
  }
  const channel = ch

  installServerWatch()
  channel.consumers++
  if (channel.consumers === 1) {
    // Starting from idle: state left over from an earlier subscription is
    // stale (a traffic history with a gap in it), so begin fresh.
    channel.state.value = channel.def.initial()
    const stop = channel.authStop
    if (stop && stop.server === serverIdentity()) fail(channel as Channel, stop.message)
    else {
      channel.authStop = null
      connect(channel as Channel)
    }
  }

  onScopeDispose(() => {
    channel.consumers--
    if (channel.consumers === 0) disconnect(channel as Channel)
  })

  return {
    state: channel.state,
    status: channel.status,
    error: channel.error,
    connected: computed(() => channel.status.value === 'open'),
  }
}

export type StreamHealth = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'offline' | 'error'

/**
 * One state for every live channel. `error` wins (it won't fix itself), then
 * `offline` (down for OFFLINE_AFTER_MS), `reconnecting`, `connecting`, and
 * `live` only when every active channel is open.
 */
export function summariseHealth(
  list: ReadonlyArray<{ status: StreamStatus; downSince: number | null }>,
  now: number,
): StreamHealth {
  const active = list.filter((c) => c.status !== 'idle')
  if (active.length === 0) return 'idle'
  if (active.some((c) => c.status === 'error')) return 'error'
  const down = active.filter((c) => c.status === 'reconnecting')
  if (down.some((c) => c.downSince !== null && now - c.downSince >= OFFLINE_AFTER_MS)) return 'offline'
  if (down.length > 0) return 'reconnecting'
  if (active.some((c) => c.status === 'connecting')) return 'connecting'
  return 'live'
}

/** Summary of every open stream, for the shell's status badge. */
export function useStreamHealth() {
  const now = useNow(1000)
  const snapshot = () =>
    channelList.value.map((c) => ({ status: c.status.value, downSince: c.downSince.value, error: c.error.value }))
  return {
    health: computed(() => summariseHealth(snapshot(), now.value)),
    /** The first channel's error message, when health is `error`. */
    error: computed(() => snapshot().find((c) => c.status === 'error')?.error ?? null),
  }
}

export { AuthLockedError }
