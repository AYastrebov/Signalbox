import { hubApiBase } from './app-mode'
import type { ConfigStatus, HubDirs, ShoesStatus } from '../types/hub'
import { ApiRequestError, isUnreachableError, NoAnswerError } from './api-error'
import { noteHubHealth, noteHubUnreachable } from './hub-health'
import { t } from '../i18n'

export interface HubStatus {
  admin_version: string
  /** Random per shoes-admin start (not secret): a change with the same `admin_version` is a restart. */
  instance_id?: string
  mode: string
  shoes: ShoesStatus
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

/**
 * What a failed `fetch` to the hub becomes: an error that says the hub didn't answer, noted for
 * the line above every page. Anything else (an abort) passes through.
 */
export function hubNoAnswer(e: unknown): unknown {
  if (!(e instanceof TypeError)) return e
  noteHubUnreachable()
  return new NoAnswerError(t('errors.noAnswer.hub'), e)
}

/** One request to the hub's own API (`/auth`, `/status`, `/config`). Not `useApi`, which targets the shoes controller. */
export function hubFetch(path: string, init?: RequestInit): Promise<Response> {
  if (import.meta.env.VITE_MOCK === 'true' && mockHubOn()) return import('../mock/hub').then((m) => m.mockHubFetch(path, init))
  return fetch(`${hubApiBase()}${path}`, init).catch((e: unknown) => {
    throw hubNoAnswer(e)
  })
}

/** Sidecar status. Each reply also updates the health lines (`lib/hub-health.ts`). */
export async function fetchHubStatus(): Promise<HubStatus> {
  const res = await hubFetch('/status')
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    const error = new ApiRequestError(body?.message || `HTTP ${res.status}`, res.status)
    // The hub answers `/status` itself, so a 502 is a reverse proxy in front of one that's down.
    if (isUnreachableError(error)) noteHubUnreachable()
    throw error
  }
  const status = (await res.json()) as HubStatus
  noteHubHealth(status)
  return status
}
