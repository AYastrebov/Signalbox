import { shallowRef } from 'vue'
import { resolveEndpoint, redirectToUnlock, AuthLockedError } from '../lib/endpoint'
import type {
  Hello,
  VersionInfo,
  Configs,
  ProxiesResponse,
  GroupsResponse,
  Proxy,
  RulesResponse,
  ConnectionsResponse,
  DelayResult,
  GroupDelayResult,
} from '../types/api'
import { mockFetch } from '../mock/server'
import { ApiRequestError, NoAnswerError } from '../lib/api-error'
import { getAppMode } from '../lib/app-mode'
import { hubNoAnswer } from '../lib/hub-api'
import { t } from '../i18n'
import { confirmSignedOut } from '../lib/session-expiry'
import { rulesOnce } from '../utils/user-listeners'
import { testControllerConnection, type ConnectionTestResult } from '../lib/connection-test'

const useMock = import.meta.env.VITE_MOCK === 'true'

function handleError(e: unknown) {
  if (e instanceof AuthLockedError) redirectToUnlock()
}

/** A failed `fetch` in words of ours; an abort passes through. */
function noAnswer(e: unknown): unknown {
  if (getAppMode() === 'hub') return hubNoAnswer(e)
  return e instanceof TypeError ? new NoAnswerError(t('errors.noAnswer.controller'), e) : e
}

/**
 * One request to the shoes controller. The server URL is the controller root
 * (a `clash_api_address` listener), so paths are used as-is: `/proxies`,
 * `/connections`, … Errors arrive as `{ message }`.
 */
async function request(path: string, serverId?: string, init: RequestInit = {}): Promise<Response> {
  let res: Response
  if (useMock) {
    res = await mockFetch(path, init)
  } else {
    const { base, token } = await resolveEndpoint(serverId)
    res = await fetch(`${base}${path}`, {
      ...init,
      headers: { ...(init.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    }).catch((e: unknown) => {
      throw noAnswer(e)
    })
  }

  if (!res.ok) {
    if (res.status === 401 && !useMock && getAppMode() === 'hub') await confirmSignedOut()
    const body = await res.json().catch(() => null)
    throw new ApiRequestError(body?.message || `HTTP ${res.status}`, res.status)
  }
  return res
}

/**
 * Check a controller URL and secret as typed, before saving. Bypasses the
 * server store and the hub, so it only makes sense in direct mode.
 */
export function testConnection(url: string, secret: string): Promise<ConnectionTestResult> {
  return testControllerConnection(url, secret, useMock ? mockFetch : undefined)
}

async function getJson<T>(path: string, serverId?: string): Promise<T> {
  const res = await request(path, serverId)
  return (await res.json()) as T
}

export function useApi(serverId?: string) {
  const loading = shallowRef(false)
  const error = shallowRef<string | null>(null)

  // Tracks loading/error for calls a view awaits on mount. Fire-and-forget
  // helpers (version probes, delay tests) skip it so they don't flicker the UI.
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

    testConnection,

    fetchHello: () => getJson<Hello>('/', serverId),
    fetchVersion: () => getJson<VersionInfo>('/version', serverId),
    fetchConfigs: () => tracked(() => getJson<Configs>('/configs', serverId)),

    fetchProxies: () =>
      tracked(async () => (await getJson<ProxiesResponse>('/proxies', serverId)).proxies),
    fetchProxy: (name: string) => getJson<Proxy>(`/proxies/${encodeURIComponent(name)}`, serverId),
    fetchGroups: () =>
      tracked(async () => (await getJson<GroupsResponse>('/group', serverId)).proxies),
    /** Switch a Selector group. Persisted only when shoes has `cache_file_path`. */
    selectProxy: async (group: string, name: string) => {
      await request(`/proxies/${encodeURIComponent(group)}`, serverId, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      })
    },
    /** HTTP HEAD through one node. 504 on timeout, 503 on failure. */
    testDelay: (name: string, url: string, timeout = 5000) =>
      getJson<DelayResult>(
        `/proxies/${encodeURIComponent(name)}/delay?${new URLSearchParams({ url, timeout: String(timeout) })}`,
        serverId,
      ),
    /** Probe every member of a group; failed members are omitted. */
    testGroupDelay: (group: string, url: string, timeout = 5000) =>
      getJson<GroupDelayResult>(
        `/group/${encodeURIComponent(group)}/delay?${new URLSearchParams({ url, timeout: String(timeout) })}`,
        serverId,
      ),

    fetchRules: () => tracked(async () => rulesOnce((await getJson<RulesResponse>('/rules', serverId)).rules)),

    fetchConnections: () => tracked(() => getJson<ConnectionsResponse>('/connections', serverId)),
    closeConnection: async (id: string) => {
      await request(`/connections/${encodeURIComponent(id)}`, serverId, { method: 'DELETE' })
    },
    closeAllConnections: async () => {
      await request('/connections', serverId, { method: 'DELETE' })
    },
  }
}

export { AuthLockedError, ApiRequestError }
export type { ConnectionTestResult }
