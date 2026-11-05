import { shallowRef } from 'vue'
import type { Ref } from 'vue'
import { hubFetch } from '../lib/hub-api'
import { ApiRequestError } from '../lib/api-error'
import { expectJson, settle } from '../lib/hub-apply'
import type { ApplyResponse } from '../lib/hub-apply'
import type { CheckResult, EntriesView, GenerateKind } from '../types/hub'

const jsonInit = (method: string, body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
})

/** Client for the hub's /entries and /generate routes. State is per instance. */
export function useHubEntries(): {
  view: Ref<EntriesView | null>
  loading: Ref<boolean>
  error: Ref<ApiRequestError | null>
  load(): Promise<void>
  check(entry: object, id?: number): Promise<CheckResult>
  add(entry: object, opts?: { note?: string; position?: number; message?: string }): Promise<ApplyResponse>
  replace(id: number, entry: object, opts?: { note?: string; enabled?: boolean; message?: string }): Promise<ApplyResponse>
  remove(id: number): Promise<ApplyResponse>
  move(id: number, position: number): Promise<ApplyResponse>
  adopt(index: number): Promise<ApplyResponse>
  toYaml(id: number): Promise<ApplyResponse>
  generate(kind: GenerateKind, body?: object): Promise<Record<string, string>>
} {
  const view = shallowRef<EntriesView | null>(null)
  const loading = shallowRef(false)
  const error = shallowRef<ApiRequestError | null>(null)

  async function load(): Promise<void> {
    loading.value = true
    try {
      view.value = await expectJson<EntriesView>(await hubFetch('/entries'))
      error.value = null
    } catch (e) {
      error.value = e instanceof ApiRequestError ? e : new ApiRequestError(e instanceof Error ? e.message : String(e), 0)
    } finally {
      loading.value = false
    }
  }

  const ifMatch = () => ({ 'If-Match': `"${view.value?.live ?? 0}"` })
  const write = async (method: string, path: string, body?: unknown): Promise<ApplyResponse> =>
    settle(await hubFetch(path, body === undefined ? { method, headers: ifMatch() } : jsonInit(method, body, ifMatch())), load)

  async function check(entry: object, id?: number): Promise<CheckResult> {
    return expectJson(await hubFetch('/entries/check', jsonInit('POST', { entry, id })))
  }

  const add: ReturnType<typeof useHubEntries>['add'] = (entry, opts = {}) => write('POST', '/entries', { entry, ...opts })
  const replace: ReturnType<typeof useHubEntries>['replace'] = (id, entry, opts = {}) =>
    write('PUT', `/entries/${id}`, { entry, ...opts })
  const remove = (id: number) => write('DELETE', `/entries/${id}`)
  const move = (id: number, position: number) => write('POST', `/entries/${id}/move`, { position })
  const adopt = (index: number) => write('POST', '/entries/adopt', { index })
  const toYaml = (id: number) => write('POST', `/entries/${id}/to-yaml`)

  async function generate(kind: GenerateKind, body?: object): Promise<Record<string, string>> {
    return expectJson(await hubFetch(`/generate/${kind}`, body ? jsonInit('POST', body) : { method: 'POST' }))
  }

  return { view, loading, error, load, check, add, replace, remove, move, adopt, toYaml, generate }
}
