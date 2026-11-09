import { hubApiBase } from './app-mode'
import type { ConfigStatus, HubDirs } from '../types/hub'
import { ApiRequestError } from './api-error'

export interface HubStatus {
  admin_version: string
  /** Random per shoes-admin start (not secret): a change with the same `admin_version` is a restart. */
  instance_id?: string
  mode: string
  shoes: {
    state: string
    pid: number | null
    restarts: number
    version: string | null
    last_error: string | null
  }
  features: string[]
  config?: ConfigStatus
  /** Relative PEM and cache paths resolve against `dirs.config`, where shoes runs. */
  dirs?: HubDirs
}

/**
 * Read per request so tests can stub the env. The `VITE_MOCK === 'true'` test stays a
 * literal in `hubFetch`: Vite replaces it at build time, which makes the mock import dead code.
 */
const mockHubOn = () => import.meta.env.VITE_MOCK_HUB === 'true'

/** One request to the hub's own API (`/auth`, `/status`, `/config`). Not `useApi`, which targets the shoes controller. */
export function hubFetch(path: string, init?: RequestInit): Promise<Response> {
  if (import.meta.env.VITE_MOCK === 'true' && mockHubOn()) return import('../mock/hub').then((m) => m.mockHubFetch(path, init))
  return fetch(`${hubApiBase()}${path}`, init)
}

/** Sidecar status. */
export async function fetchHubStatus(): Promise<HubStatus> {
  const res = await hubFetch('/status')
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new ApiRequestError(body?.message || `HTTP ${res.status}`, res.status)
  }
  return (await res.json()) as HubStatus
}
