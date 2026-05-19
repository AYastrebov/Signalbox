import { shallowRef, onScopeDispose } from 'vue'
import { useServerStore, AuthLockedError } from '../stores/server'
import router from '../router'
import type { StatsSnapshot, TunnelInfo, SystemStats } from '../types/api'
import { MockWebSocket } from '../mock/server'

const useMock = import.meta.env.VITE_MOCK === 'true'

// Module-level state — one socket shared by every consumer. Lifecycle is
// reference-counted; the socket opens when the first view mounts and closes
// when the last one unmounts.
const tunnels = shallowRef<TunnelInfo[]>([])
const system = shallowRef<SystemStats | null>(null)
const connected = shallowRef(false)
const lastUpdate = shallowRef<string | null>(null)

let ws: WebSocket | MockWebSocket | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let manualClose = false
let consumers = 0
let openingPromise: Promise<void> | null = null

async function open() {
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) return
  if (openingPromise) return openingPromise

  openingPromise = doOpen()
  try {
    await openingPromise
  } finally {
    openingPromise = null
  }
}

async function doOpen() {
  manualClose = false

  if (useMock) {
    ws = new MockWebSocket('mock:///api/v1/ws/stats')
  } else {
    try {
      const serverStore = useServerStore()
      const token = await serverStore.getResolvedToken()
      const base = serverStore.getResolvedUrl() || window.location.origin
      const wsBase = base.replace(/^http/, 'ws')
      const url = token
        ? `${wsBase}/api/v1/ws/stats?token=${encodeURIComponent(token)}`
        : `${wsBase}/api/v1/ws/stats`
      ws = new WebSocket(url)
    } catch (e) {
      if (e instanceof AuthLockedError) {
        router.push({ name: 'unlock', query: { redirect: router.currentRoute.value.fullPath } })
      }
      throw e
    }
  }

  ws.onopen = () => {
    connected.value = true
  }

  ws.onmessage = (event: { data: string }) => {
    const snapshot: StatsSnapshot = JSON.parse(event.data)
    tunnels.value = snapshot.data
    if (snapshot.system) system.value = snapshot.system
    lastUpdate.value = snapshot.timestamp
  }

  ws.onclose = () => {
    connected.value = false
    if (manualClose) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (consumers > 0) open()
    }, 5000)
  }

  ws.onerror = () => {
    ws?.close()
  }
}

function close() {
  manualClose = true
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  ws?.close()
  ws = null
  connected.value = false
}

/**
 * Subscribe to the live tunnel-stats WebSocket. Opens the connection on
 * first mount, closes it when the last consumer unmounts. Multiple views
 * calling useWebSocket() share the same socket.
 */
export function useWebSocket() {
  consumers++
  if (consumers === 1) open()

  onScopeDispose(() => {
    consumers--
    if (consumers === 0) close()
  })

  return { tunnels, system, connected, lastUpdate }
}

export { AuthLockedError }
