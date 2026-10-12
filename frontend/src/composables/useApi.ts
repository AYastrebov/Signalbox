import { shallowRef } from 'vue'
import { useServerStore, AuthLockedError } from '../stores/server'
import router from '../router'
import type {
  Hello,
  VersionInfo,
  Configs,
  ProxiesResponse,
  Proxy,
  RulesResponse,
  ConnectionsResponse,
} from '../types/api'
import { mockFetch } from '../mock/server'

const useMock = import.meta.env.VITE_MOCK === 'true'

export class ApiRequestError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiRequestError'
    this.status = status
  }
}

function handleError(e: unknown) {
  if (e instanceof AuthLockedError) {
    router.push({ name: 'unlock', query: { redirect: router.currentRoute.value.fullPath } })
  }
}

/**
 * One request to the shoes controller. The server URL is the controller root
 * (the `clash_api.listen` address), so paths are used as-is: `/proxies`,
 * `/connections`, … Errors arrive as `{ message }`.
 */
async function request(path: string, serverId?: string, init: RequestInit = {}): Promise<Response> {
  let res: Response
  if (useMock) {
    res = await mockFetch(path, init)
  } else {
    const serverStore = useServerStore()
    const token = await serverStore.getResolvedToken(serverId)
    const base = (serverStore.getResolvedUrl(serverId) || '').replace(/\/+$/, '')
    res = await fetch(`${base}${path}`, {
      ...init,
      headers: { ...(init.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    })
  }

  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new ApiRequestError(body?.message || `HTTP ${res.status}`, res.status)
  }
  return res
}

async function getJson<T>(path: string, serverId?: string): Promise<T> {
  const res = await request(path, serverId)
  return (await res.json()) as T
}

export function useApi(serverId?: string) {
  const loading = shallowRef(false)
  const error = shallowRef<string | null>(null)

  // Tracks loading/error for calls a view awaits on mount. Fire-and-forget
  // helpers (version probes, metrics) skip it so they don't flicker the UI.
  async function tracked<T>(fn: () => Promise<T>): Promise<T> {
    loading.value = true
    error.value = null
    try {
      return await fn()
    } catch (e) {
      error.value = (e as Error).message
      handleError(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  return {
    loading,
    error,

    fetchHello: () => getJson<Hello>('/', serverId),
    fetchVersion: () => getJson<VersionInfo>('/version', serverId),
    fetchConfigs: () => tracked(() => getJson<Configs>('/configs', serverId)),

    fetchProxies: () =>
      tracked(async () => (await getJson<ProxiesResponse>('/proxies', serverId)).proxies),
    fetchProxy: (name: string) => getJson<Proxy>(`/proxies/${encodeURIComponent(name)}`, serverId),
    fetchGroups: () =>
      tracked(async () => (await getJson<ProxiesResponse>('/group', serverId)).proxies),

    fetchRules: () => tracked(async () => (await getJson<RulesResponse>('/rules', serverId)).rules),

    fetchConnections: () => tracked(() => getJson<ConnectionsResponse>('/connections', serverId)),
    closeConnection: async (id: string) => {
      await request(`/connections/${encodeURIComponent(id)}`, serverId, { method: 'DELETE' })
    },
    closeAllConnections: async () => {
      await request('/connections', serverId, { method: 'DELETE' })
    },

    /** Prometheus text exposition from GET /metrics. */
    fetchMetrics: async () => (await request('/metrics', serverId)).text(),
  }
}

export { AuthLockedError }
