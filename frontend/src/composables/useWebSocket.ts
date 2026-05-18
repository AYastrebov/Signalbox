import { shallowRef, onScopeDispose } from 'vue'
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

function open() {
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) return

  manualClose = false
  const token = import.meta.env.VITE_API_TOKEN || ''

  if (useMock) {
    ws = new MockWebSocket('mock:///api/v1/ws/stats')
  } else {
    const base = import.meta.env.VITE_API_URL || window.location.origin
    const wsBase = base.replace(/^http/, 'ws')
    ws = new WebSocket(`${wsBase}/api/v1/ws/stats?token=${encodeURIComponent(token)}`)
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
