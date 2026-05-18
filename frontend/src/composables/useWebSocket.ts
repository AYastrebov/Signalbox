import { shallowRef, onUnmounted } from 'vue'
import type { StatsSnapshot, TunnelInfo, SystemStats } from '../types/api'
import { MockWebSocket } from '../mock/server'

const useMock = import.meta.env.VITE_MOCK === 'true'

export function useWebSocket() {
  const tunnels = shallowRef<TunnelInfo[]>([])
  const system = shallowRef<SystemStats | null>(null)
  const connected = shallowRef(false)
  const lastUpdate = shallowRef<string | null>(null)

  let ws: WebSocket | MockWebSocket | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null

  function connect() {
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return

    const token = import.meta.env.VITE_API_TOKEN || ''

    if (useMock) {
      ws = new MockWebSocket('mock://stats')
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
      reconnectTimer = setTimeout(connect, 5000)
    }

    ws.onerror = () => {
      ws?.close()
    }
  }

  function disconnect() {
    if (reconnectTimer) clearTimeout(reconnectTimer)
    ws?.close()
    ws = null
    connected.value = false
  }

  onUnmounted(disconnect)

  return { tunnels, system, connected, lastUpdate, connect, disconnect }
}
