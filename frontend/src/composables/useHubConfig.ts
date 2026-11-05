import { shallowRef } from 'vue'
import type { Ref } from 'vue'
import { hubFetch } from '../lib/hub-api'
import { ApiRequestError } from '../lib/api-error'
import type {
  ApplyResult,
  CheckResult,
  ConfigView,
  Problem,
  Revision,
  RevisionSummary,
} from '../types/hub'

/**
 * What a write can come back with. 200/202/409 carry `result`; 412 carries
 * `live` (the revision that won) and `message`; 422 carries `problems`; 423
 * (the file drifted) carries `message`.
 */
export interface ApplyResponse {
  status: 200 | 202 | 409 | 412 | 422 | 423
  result?: ApplyResult
  problems?: Problem[]
  live?: number | null
  message?: string
}

const APPLY_STATUSES = new Set([200, 202, 409, 412, 422, 423])

async function errorFrom(res: Response): Promise<ApiRequestError> {
  const body = await res.json().catch(() => null)
  return new ApiRequestError(body?.message || `HTTP ${res.status}`, res.status)
}

async function expectJson<T>(res: Response): Promise<T> {
  if (!res.ok) throw await errorFrom(res)
  return (await res.json()) as T
}

const jsonInit = (method: string, body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
})

let schemaCache: Promise<object> | null = null

/** Client for the hub's /config routes. State is per instance; the schema cache is shared. */
export function useHubConfig(): {
  view: Ref<ConfigView | null>
  etag: Ref<string | null>
  loading: Ref<boolean>
  error: Ref<string | null>
  load(): Promise<void>
  check(customYaml: string): Promise<CheckResult>
  apply(customYaml: string, message?: string): Promise<ApplyResponse>
  revisions(before?: number): Promise<RevisionSummary[]>
  revision(id: number): Promise<Revision>
  restore(id: number): Promise<ApplyResponse>
  resolveDrift(how: 'import' | 'overwrite'): Promise<ApplyResponse>
  schema(): Promise<object>
} {
  const view = shallowRef<ConfigView | null>(null)
  const etag = shallowRef<string | null>(null)
  const loading = shallowRef(false)
  const error = shallowRef<string | null>(null)
  let checkAbort: AbortController | null = null

  async function load(): Promise<void> {
    loading.value = true
    try {
      const res = await hubFetch('/config')
      const body = await expectJson<ConfigView>(res)
      view.value = body
      etag.value = res.headers.get('ETag') ?? `"${body.live?.id ?? 0}"`
      error.value = null
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  }

  async function check(customYaml: string): Promise<CheckResult> {
    checkAbort?.abort()
    const mine = new AbortController()
    checkAbort = mine
    const res = await hubFetch('/config/check', { ...jsonInit('POST', { custom_yaml: customYaml }), signal: mine.signal })
    // A newer check has started: this answer is stale, whatever the transport did with the signal.
    if (mine.signal.aborted) throw new DOMException('Superseded by a newer check', 'AbortError')
    if (res.status === 422) {
      const body = await res.json().catch(() => null)
      return { ok: false, problems: body?.problems ?? [], impact: null }
    }
    const result = await expectJson<CheckResult>(res)
    if (mine.signal.aborted) throw new DOMException('Superseded by a newer check', 'AbortError')
    return result
  }

  /** Turn a write's response into an ApplyResponse and refresh the view when the live config may have moved. */
  async function settle(res: Response): Promise<ApplyResponse> {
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
    if (out.result) await load()
    return out
  }

  const ifMatch = () => ({ 'If-Match': etag.value ?? '"0"' })

  async function apply(customYaml: string, message?: string): Promise<ApplyResponse> {
    return settle(await hubFetch('/config', jsonInit('PUT', { custom_yaml: customYaml, message }, ifMatch())))
  }

  async function revisions(before?: number): Promise<RevisionSummary[]> {
    const query = before === undefined ? '' : `?before=${before}`
    return expectJson(await hubFetch(`/config/revisions${query}`))
  }

  async function revision(id: number): Promise<Revision> {
    return expectJson(await hubFetch(`/config/revisions/${id}`))
  }

  async function restore(id: number): Promise<ApplyResponse> {
    return settle(await hubFetch(`/config/revisions/${id}/restore`, { method: 'POST', headers: ifMatch() }))
  }

  async function resolveDrift(how: 'import' | 'overwrite'): Promise<ApplyResponse> {
    return settle(await hubFetch(`/config/drift/${how}`, { method: 'POST' }))
  }

  function schema(): Promise<object> {
    schemaCache ??= hubFetch('/config/schema')
      .then((res) => expectJson<object>(res))
      .catch((e) => {
        schemaCache = null
        throw e
      })
    return schemaCache
  }

  return { view, etag, loading, error, load, check, apply, revisions, revision, restore, resolveDrift, schema }
}
