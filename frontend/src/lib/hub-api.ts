import { hubApiBase } from './app-mode'
import type { ConfigStatus } from '../types/hub'
import { ApiRequestError } from './api-error'

export interface HubStatus {
  admin_version: string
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
}

const useMockHub = import.meta.env.VITE_MOCK === 'true' && import.meta.env.VITE_MOCK_HUB === 'true'

/** One request to the hub's own API (`/auth`, `/status`, `/config`). Not `useApi`, which targets the shoes controller. */
export function hubFetch(path: string, init?: RequestInit): Promise<Response> {
  if (useMockHub) return import('../mock/hub').then((m) => m.mockHubFetch(path, init))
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
