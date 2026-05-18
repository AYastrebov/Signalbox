import { shallowRef } from 'vue'
import type {
  ApiResponse,
  ServerInfo,
  PeerInfo,
  PeerDetail,
  TunnelInfo,
  SystemStats,
  VersionInfo,
  ServiceInfo,
  LogsPage,
  LogsQuery,
} from '../types/api'
import { mockFetch } from '../mock/server'

const useMock = import.meta.env.VITE_MOCK === 'true'

const apiBase = import.meta.env.VITE_API_URL || ''
const apiToken = import.meta.env.VITE_API_TOKEN || ''

async function apiFetch<T>(path: string): Promise<T> {
  const fetchFn = useMock ? mockFetch : fetch
  const url = `${apiBase}${path}`

  const res = await fetchFn(url, {
    headers: apiToken ? { Authorization: `Bearer ${apiToken}` } : {},
  })

  if (!res.ok) {
    const body = await res.json().catch(() => null)
    const message = body?.error?.message || `HTTP ${res.status}`
    throw new Error(message)
  }

  const body = (await res.json()) as ApiResponse<T>
  return body.data
}

async function apiRaw(path: string, init?: RequestInit): Promise<Response> {
  const fetchFn = useMock ? mockFetch : fetch
  const url = `${apiBase}${path}`

  const res = await fetchFn(url, {
    ...init,
    headers: { ...(init?.headers || {}), ...(apiToken ? { Authorization: `Bearer ${apiToken}` } : {}) },
  })

  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.error?.message || `HTTP ${res.status}`)
  }

  return res
}

function buildLogsQuery(q?: LogsQuery): string {
  if (!q) return ''
  const params = new URLSearchParams()
  if (q.limit) params.set('limit', String(q.limit))
  if (q.before) params.set('before', q.before)
  if (q.level?.length) params.set('level', q.level.join(','))
  if (q.source?.length) params.set('source', q.source.join(','))
  const s = params.toString()
  return s ? `?${s}` : ''
}

export function useApi() {
  const loading = shallowRef(false)
  const error = shallowRef<string | null>(null)

  async function fetchSystem(): Promise<SystemStats> {
    loading.value = true
    error.value = null
    try {
      return await apiFetch<SystemStats>('/api/v1/system')
    } catch (e) {
      error.value = (e as Error).message
      throw e
    } finally {
      loading.value = false
    }
  }

  async function fetchServer(): Promise<ServerInfo> {
    loading.value = true
    error.value = null
    try {
      return await apiFetch<ServerInfo>('/api/v1/server')
    } catch (e) {
      error.value = (e as Error).message
      throw e
    } finally {
      loading.value = false
    }
  }

  async function fetchVersion(): Promise<VersionInfo> {
    return apiFetch<VersionInfo>('/api/v1/version')
  }

  async function fetchServices(): Promise<ServiceInfo[]> {
    return apiFetch<ServiceInfo[]>('/api/v1/services')
  }

  async function fetchTunnels(): Promise<TunnelInfo[]> {
    loading.value = true
    error.value = null
    try {
      return await apiFetch<TunnelInfo[]>('/api/v1/tunnels')
    } catch (e) {
      error.value = (e as Error).message
      throw e
    } finally {
      loading.value = false
    }
  }

  async function fetchTunnel(name: string): Promise<TunnelInfo> {
    return apiFetch<TunnelInfo>(`/api/v1/tunnels/${encodeURIComponent(name)}`)
  }

  async function fetchPeers(): Promise<PeerInfo[]> {
    loading.value = true
    error.value = null
    try {
      return await apiFetch<PeerInfo[]>('/api/v1/peers')
    } catch (e) {
      error.value = (e as Error).message
      throw e
    } finally {
      loading.value = false
    }
  }

  async function fetchPeer(id: string): Promise<PeerDetail> {
    loading.value = true
    error.value = null
    try {
      return await apiFetch<PeerDetail>(`/api/v1/peers/${encodeURIComponent(id)}`)
    } catch (e) {
      error.value = (e as Error).message
      throw e
    } finally {
      loading.value = false
    }
  }

  async function fetchPeerConfig(id: string, opts: { inline?: boolean } = {}): Promise<string> {
    const suffix = opts.inline ? '?inline=1' : ''
    const res = await apiRaw(`/api/v1/peers/${encodeURIComponent(id)}/config${suffix}`)
    return res.text()
  }

  async function probePeerQr(id: string): Promise<boolean> {
    try {
      await apiRaw(`/api/v1/peers/${encodeURIComponent(id)}/qr`, { method: 'HEAD' })
      return true
    } catch {
      return false
    }
  }

  // Fetches the QR through the auth-bearing client and returns an object URL
  // ready to drop into <img src>. Caller is responsible for URL.revokeObjectURL.
  async function getPeerQrSrc(id: string): Promise<string> {
    const res = await apiRaw(`/api/v1/peers/${encodeURIComponent(id)}/qr`)
    const blob = await res.blob()
    return URL.createObjectURL(blob)
  }

  async function fetchLogs(query?: LogsQuery): Promise<LogsPage> {
    return apiFetch<LogsPage>(`/api/v1/logs${buildLogsQuery(query)}`)
  }

  return {
    loading,
    error,
    fetchSystem,
    fetchServer,
    fetchVersion,
    fetchServices,
    fetchTunnels,
    fetchTunnel,
    fetchPeers,
    fetchPeer,
    fetchPeerConfig,
    probePeerQr,
    getPeerQrSrc,
    fetchLogs,
  }
}
