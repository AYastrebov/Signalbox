import { hubApiBase } from './app-mode'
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
}

/** Sidecar status. Plain fetch, not `useApi` (which targets the shoes controller). */
export async function fetchHubStatus(): Promise<HubStatus> {
  const res = await fetch(`${hubApiBase()}/status`)
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new ApiRequestError(body?.message || `HTTP ${res.status}`, res.status)
  }
  return (await res.json()) as HubStatus
}
