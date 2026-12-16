import { computed, shallowRef } from 'vue'
import type { Ref } from 'vue'
import { hubFetch } from '../lib/hub-api'
import { useHubReturn } from './useHubReturn'
import { expectJson, settle as settleResponse } from '../lib/hub-apply'
import type { ApplyResponse } from '../lib/hub-apply'
import type {
  CheckResult,
  ConfigView,
  DriftView,
  Revision,
  RevisionSummary,
} from '../types/hub'

const jsonInit = (method: string, body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
})

let schemaCache: Promise<object> | null = null

export type { ApplyResponse }

/** Client for the hub's /config routes. State is per instance; the schema cache is shared. */
export function useHubConfig(): {
  view: Ref<ConfigView | null>
  etag: Ref<string | null>
  loading: Ref<boolean>
  error: Ref<string | null>
  load(): Promise<void>
  noteDrift(drift: boolean): void
  /** The file as the panel wrote it and as it is on disk. */
  drift(): Promise<DriftView>
  check(customYaml: string): Promise<CheckResult>
  apply(customYaml: string, message?: string): Promise<ApplyResponse>
  revisions(before?: number): Promise<RevisionSummary[]>
  revision(id: number): Promise<Revision>
  restore(id: number): Promise<ApplyResponse>
  resolveDrift(how: 'import' | 'overwrite'): Promise<ApplyResponse>
  reload(): Promise<ApplyResponse>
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

  useHubReturn(computed(() => error.value && !view.value), load)

  /**
   * `/status` says the file drifted, or no longer does. Only the flag changes: taking the ETag
   * of a later revision along would let an edit made on this one overwrite it unasked.
   */
  function noteDrift(drift: boolean): void {
    if (view.value && view.value.drift !== drift) view.value = { ...view.value, drift }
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
      return { ok: false, problems: body?.problems ?? [], impact: null, certificates: [] }
    }
    const result = await expectJson<CheckResult>(res)
    if (mine.signal.aborted) throw new DOMException('Superseded by a newer check', 'AbortError')
    return result
  }

  /** Turn a write's response into an ApplyResponse and refresh the view when the live config may have moved. */
  const settle = (res: Response) => settleResponse(res, load)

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

  const drift = async (): Promise<DriftView> => expectJson(await hubFetch('/config/drift'))

  async function resolveDrift(how: 'import' | 'overwrite'): Promise<ApplyResponse> {
    return settle(await hubFetch(`/config/drift/${how}`, { method: 'POST' }))
  }

  /** Reloads shoes on the live file, for files it reads that the hub doesn't write (rule sets, PEM paths). No new revision. */
  async function reload(): Promise<ApplyResponse> {
    return settle(await hubFetch('/config/reload', { method: 'POST', headers: ifMatch() }))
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

  return { view, etag, loading, error, load, noteDrift, drift, check, apply, revisions, revision, restore, resolveDrift, reload, schema }
}
