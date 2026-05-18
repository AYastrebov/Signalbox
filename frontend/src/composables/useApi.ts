import { shallowRef } from 'vue'
import type { ApiResponse, ServerInfo, PeerInfo, PeerDetail, TunnelInfo, SystemStats } from '../types/api'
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

async function apiRaw(path: string): Promise<Response> {
  const fetchFn = useMock ? mockFetch : fetch
  const url = `${apiBase}${path}`

  const res = await fetchFn(url, {
    headers: apiToken ? { Authorization: `Bearer ${apiToken}` } : {},
  })

  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.error?.message || `HTTP ${res.status}`)
  }

  return res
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

  async function fetchPeerConfig(id: string): Promise<string> {
    const res = await apiRaw(`/api/v1/peers/${encodeURIComponent(id)}/config`)
    return res.text()
  }

  function getPeerQrUrl(id: string): string {
    if (useMock) return `/api/v1/peers/${encodeURIComponent(id)}/qr`
    return `${apiBase}/api/v1/peers/${encodeURIComponent(id)}/qr`
  }

  return { loading, error, fetchSystem, fetchServer, fetchTunnels, fetchPeers, fetchPeer, fetchPeerConfig, getPeerQrUrl }
}
