import { shallowRef, computed, watch, effectScope, onScopeDispose, type ShallowRef } from 'vue'
import { useServerStore } from '../stores/server'
import { resolveEndpoint, redirectToUnlock, AuthLockedError } from '../lib/endpoint'
import { MockWebSocket } from '../mock/server'
import { getAppMode } from '../lib/app-mode'
import { confirmSignedOut } from '../lib/session-expiry'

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

type Socket = WebSocket | MockWebSocket

interface Channel<F = unknown, S = unknown> {
  def: StreamDef<F, S>
  state: ShallowRef<S>
  status: ShallowRef<StreamStatus>
  consumers: number
  ws: Socket | null
  timer: ReturnType<typeof setTimeout> | null
  attempts: number
  /** Bumped on every close so late events from an old socket are ignored. */
  generation: number
}

// Backoff between reconnect attempts. A controller restart (its listener and
// secret only change on restart) usually comes back within the first step.
const BACKOFF_MS = [1000, 2000, 5000, 10000, 30000]

const channels = new Map<string, Channel>()
let serverWatchInstalled = false

async function openSocket(path: string): Promise<Socket> {
  if (useMock) return new MockWebSocket(`mock://${path}`)

  const { base, token } = await resolveEndpoint()
  const url = new URL(`${base.replace(/^http/, 'ws')}${path}`)
  // Browsers can't set headers on a WebSocket handshake; shoes accepts the
  // secret as ?token= on upgrades only.
  if (token) url.searchParams.set('token', token)
  return new WebSocket(url.toString())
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
    ch.status.value = 'error'
    if (e instanceof AuthLockedError) redirectToUnlock()
    return
  }

  // A disconnect or server switch happened while we were resolving the token.
  if (generation !== ch.generation || ch.consumers === 0) {
    ws.close()
    return
  }
  ch.ws = ws

  ws.onopen = () => {
    if (generation !== ch.generation) return
    // Every new socket starts a fresh session: a new subscription's first
    // traffic/memory frames can be zeros, so state from before a drop would
    // misplot. Logs have no backlog, so lines missed while down stay missed.
    ch.state.value = ch.def.initial()
    ch.attempts = 0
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
  ws.onclose = () => {
    if (generation !== ch.generation) return
    ch.ws = null
    if (useMock || getAppMode() !== 'hub') {
      scheduleReconnect(ch)
      return
    }
    // Hub mode: a close may mean the session expired. Retrying would only
    // hit 401 forever, so check first. If the hub is unreachable the check
    // fails too and we keep the usual backoff.
    void confirmSignedOut().then((signedOut) => {
      if (generation !== ch.generation) return
      if (signedOut) ch.status.value = 'error'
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
  ch.status.value = 'idle'
}

// Retarget every live stream when the active server changes: drop the old
// server's state so its numbers never render under the new server's name.
function installServerWatch() {
  if (serverWatchInstalled || useMock) return
  serverWatchInstalled = true
  const serverStore = useServerStore()
  // Detached scope: the watch must outlive whichever component happened to
  // create the first stream.
  effectScope(true).run(() => watch(
    // Editing the active server's URL or secret retargets too, not only switching.
    () => [serverStore.activeServerId, serverStore.activeServer?.url, serverStore.activeServer?.token],
    () => {
      for (const ch of channels.values()) {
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
      consumers: 0,
      ws: null,
      timer: null,
      attempts: 0,
      generation: 0,
    }
    channels.set(def.key, ch as Channel)
  }
  const channel = ch

  installServerWatch()
  channel.consumers++
  if (channel.consumers === 1) {
    // Starting from idle: state left over from an earlier subscription is
    // stale (a traffic history with a gap in it), so begin fresh.
    channel.state.value = channel.def.initial()
    connect(channel as Channel)
  }

  onScopeDispose(() => {
    channel.consumers--
    if (channel.consumers === 0) disconnect(channel as Channel)
  })

  return {
    state: channel.state,
    status: channel.status,
    connected: computed(() => channel.status.value === 'open'),
  }
}

export { AuthLockedError }
