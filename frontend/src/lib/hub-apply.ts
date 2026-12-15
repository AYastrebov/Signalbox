import { ApiRequestError } from './api-error'
import { askHubHealth } from './hub-health'
import type { ApplyResult, Problem } from '../types/hub'

/**
 * What a write can come back with. 200/202/409 carry `result`; 412 carries
 * `live` (the revision that won) and `message`; 422 carries `problems` (or only
 * a `message`); 423 (the file drifted) carries `message`.
 */
export interface ApplyResponse {
  status: 200 | 202 | 409 | 412 | 422 | 423
  result?: ApplyResult
  problems?: Problem[]
  live?: number | null
  message?: string
}

const APPLY_STATUSES = new Set([200, 202, 409, 412, 422, 423])

export async function errorFrom(res: Response): Promise<ApiRequestError> {
  const body = await res.json().catch(() => null)
  return new ApiRequestError(body?.message || `HTTP ${res.status}`, res.status)
}

export async function expectJson<T>(res: Response): Promise<T> {
  if (!res.ok) throw await errorFrom(res)
  return (await res.json()) as T
}

/**
 * Turn a write's response into an ApplyResponse, calling `reload` when the
 * live config may have moved (the response carries a result).
 */
export async function settle(res: Response, reload: () => Promise<void>): Promise<ApplyResponse> {
  if (!APPLY_STATUSES.has(res.status)) throw await errorFrom(res)
  const status = res.status as ApplyResponse['status']
  const body = await res.json().catch(() => null)
  let out: ApplyResponse
  switch (status) {
    case 200:
    case 202:
    case 409:
      // A 409 without an outcome is the drift routes' "No drift".
      out = body && 'outcome' in body ? { status, result: body as ApplyResult } : { status, message: body?.message }
      break
    case 412:
      out = { status, live: body?.live ?? null, message: body?.message }
      break
    case 422:
      out = { status, problems: body?.problems ?? [], message: body?.message }
      break
    case 423:
      out = { status, message: body?.message }
      break
  }
  if (out.result) await reload()
  // The write may have restarted shoes or settled the file's drift, or been refused for it.
  if (out.result || status === 423) askHubHealth()
  return out
}
