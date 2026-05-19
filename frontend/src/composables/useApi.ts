import { shallowRef } from 'vue'
import { useServerStore, AuthLockedError } from '../stores/server'
import router from '../router'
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

function handleError(e: unknown) {
  if (e instanceof AuthLockedError) {
    router.push({ name: 'unlock', query: { redirect: router.currentRoute.value.fullPath } })
  }
}

const useMock = import.meta.env.VITE_MOCK === 'true'

async function apiFetch<T>(path: string, serverId?: string): Promise<T> {
  const fetchFn = useMock ? mockFetch : fetch

  if (useMock) {
    const res = await fetchFn(path, {})
    if (!res.ok) {
      const body = await res.json().catch(() => null)
      throw new Error(body?.error?.message || `HTTP ${res.status}`)
    }
    const body = (await res.json()) as ApiResponse<T>
    return body.data
  }

  const serverStore = useServerStore()
  const token = await serverStore.getResolvedToken(serverId)
  const base = serverStore.getResolvedUrl(serverId) || ''
  const url = `${base}${path}`

  const res = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })

  if (!res.ok) {
    const body = await res.json().catch(() => null)
    const message = body?.error?.message || `HTTP ${res.status}`
    throw new Error(message)
  }

  const body = (await res.json()) as ApiResponse<T>
  return body.data
}

async function apiRaw(path: string, serverId?: string, init?: RequestInit): Promise<Response> {
  const fetchFn = useMock ? mockFetch : fetch

  if (useMock) {
    const res = await fetchFn(path, init || {})
    if (!res.ok) {
      const body = await res.json().catch(() => null)
      throw new Error(body?.error?.message || `HTTP ${res.status}`)
    }
    return res
  }

  const serverStore = useServerStore()
  const token = await serverStore.getResolvedToken(serverId)
  const base = serverStore.getResolvedUrl(serverId) || ''
  const url = `${base}${path}`

  const res = await fetch(url, {
    ...init,
    headers: { ...(init?.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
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

export function useApi(serverId?: string) {
  const loading = shallowRef(false)
  const error = shallowRef<string | null>(null)

  async function fetchSystem(): Promise<SystemStats> {
    loading.value = true
    error.value = null
    try {
      return await apiFetch<SystemStats>('/api/v1/system', serverId)
    } catch (e) {
      error.value = (e as Error).message
      handleError(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function fetchServer(): Promise<ServerInfo> {
    loading.value = true
    error.value = null
    try {
      return await apiFetch<ServerInfo>('/api/v1/server', serverId)
    } catch (e) {
      error.value = (e as Error).message
      handleError(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function fetchVersion(): Promise<VersionInfo> {
    return apiFetch<VersionInfo>('/api/v1/version', serverId)
  }

  async function fetchServices(): Promise<ServiceInfo[]> {
    return apiFetch<ServiceInfo[]>('/api/v1/services', serverId)
  }

  async function fetchTunnels(): Promise<TunnelInfo[]> {
    loading.value = true
    error.value = null
    try {
      return await apiFetch<TunnelInfo[]>('/api/v1/tunnels', serverId)
    } catch (e) {
      error.value = (e as Error).message
      handleError(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function fetchTunnel(name: string): Promise<TunnelInfo> {
    return apiFetch<TunnelInfo>(`/api/v1/tunnels/${encodeURIComponent(name)}`, serverId)
  }

  async function fetchPeers(): Promise<PeerInfo[]> {
    loading.value = true
    error.value = null
    try {
      return await apiFetch<PeerInfo[]>('/api/v1/peers', serverId)
    } catch (e) {
      error.value = (e as Error).message
      handleError(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function fetchPeer(id: string): Promise<PeerDetail> {
    loading.value = true
    error.value = null
    try {
      return await apiFetch<PeerDetail>(`/api/v1/peers/${encodeURIComponent(id)}`, serverId)
    } catch (e) {
      error.value = (e as Error).message
      handleError(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function fetchPeerConfig(id: string, opts: { inline?: boolean } = {}): Promise<string> {
    const suffix = opts.inline ? '?inline=1' : ''
    const res = await apiRaw(`/api/v1/peers/${encodeURIComponent(id)}/config${suffix}`, serverId)
    return res.text()
  }

  async function probePeerQr(id: string): Promise<boolean> {
    try {
      await apiRaw(`/api/v1/peers/${encodeURIComponent(id)}/qr`, serverId, { method: 'HEAD' })
      return true
    } catch {
      return false
    }
  }

  async function getPeerQrSrc(id: string): Promise<string> {
    const res = await apiRaw(`/api/v1/peers/${encodeURIComponent(id)}/qr`, serverId)
    const blob = await res.blob()
    return URL.createObjectURL(blob)
  }

  async function fetchLogs(query?: LogsQuery): Promise<LogsPage> {
    return apiFetch<LogsPage>(`/api/v1/logs${buildLogsQuery(query)}`, serverId)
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

export { AuthLockedError }
