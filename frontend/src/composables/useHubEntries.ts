import { shallowRef } from 'vue'
import type { Ref } from 'vue'
import { hubFetch } from '../lib/hub-api'
import { ApiRequestError } from '../lib/api-error'
import { expectJson, settle } from '../lib/hub-apply'
import type { ApplyResponse } from '../lib/hub-apply'
import type { AcmeTerms, AmneziaVersion, CheckResult, EntriesView, GenerateKind, ImportedClient, PreparedClient, ShareResult, Sharing, WireguardClientList } from '../types/hub'

const jsonInit = (method: string, body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
})

/**
 * The hub's generators. The field generators answer strings; `acme-terms` reads an ACME
 * directory's terms of service, `null` when the directory names none (a 502 when it can't be read);
 * `amnezia-params` makes a whole `amnezia` block.
 */
export interface Generate {
  (kind: 'acme-terms', body: { directory_url: string }): Promise<AcmeTerms>
  (kind: 'amnezia-params', body?: { version: AmneziaVersion }): Promise<{ amnezia: Record<string, unknown> }>
  (kind: GenerateKind, body?: object): Promise<Record<string, string>>
}

/** What Share asks for; `client` is one WireGuard client's public key and `user` a user's id, for that config alone. */
export interface ShareRequest {
  host: string
  port?: number
  insecure?: boolean
  client?: string
  user?: string
}

/** Client for the hub's /entries, /wireguard-clients and /generate routes. State is per instance. */
export function useHubEntries(): {
  view: Ref<EntriesView | null>
  loading: Ref<boolean>
  error: Ref<ApiRequestError | null>
  load(): Promise<void>
  /** `enabled: false` checks row `id` turned off (the Disable review's impact). */
  check(entry: object, id?: number, enabled?: boolean): Promise<CheckResult>
  add(entry: object, opts?: { note?: string; position?: number; message?: string }): Promise<ApplyResponse>
  replace(id: number, entry: object, opts?: { note?: string; enabled?: boolean; message?: string }): Promise<ApplyResponse>
  remove(id: number, message?: string): Promise<ApplyResponse>
  move(id: number, position: number, message?: string): Promise<ApplyResponse>
  adopt(index: number, message?: string): Promise<ApplyResponse>
  toYaml(id: number, message?: string): Promise<ApplyResponse>
  /** Shares a WireGuard listener with users, or stops (spec 31). */
  setSharing(id: number, sharing: Sharing): Promise<ApplyResponse>
  /** A listener's share links (spec 29); a link is a credential, so keep the answer out of stores and logs. */
  share(id: number, body: ShareRequest): Promise<ShareResult>
  /** The same for a listener written in the YAML editor, by its item index (as Adopt names it), against the live revision. */
  shareCustom(index: number, body: ShareRequest): Promise<ShareResult>
  /** Every WireGuard listener's clients (spec 32). */
  clients(): Promise<WireguardClientList>
  /** `entry` with one more client. The hub keeps the key it made; nothing is applied until the entry is. */
  prepareClient(entry: object, name: string, publicKey?: string): Promise<PreparedClient>
  renameClient(publicKey: string, name: string): Promise<void>
  /** Remembers the clients of a server about to be added (stage 4). Their keys stay out of stores and logs. */
  importClients(clients: ImportedClient[]): Promise<void>
  generate: Generate
} {
  const view = shallowRef<EntriesView | null>(null)
  const loading = shallowRef(false)
  const error = shallowRef<ApiRequestError | null>(null)

  // Only the newest load may write the refs, so a slow older answer never
  // overwrites a newer one, and `loading` lasts until the newest ends.
  let loadSeq = 0
  async function load(): Promise<void> {
    const mine = ++loadSeq
    loading.value = true
    try {
      const next = await expectJson<EntriesView>(await hubFetch('/entries'))
      if (mine === loadSeq) {
        view.value = next
        error.value = null
      }
    } catch (e) {
      if (mine === loadSeq) {
        error.value = e instanceof ApiRequestError ? e : new ApiRequestError(e instanceof Error ? e.message : String(e), 0)
      }
    } finally {
      if (mine === loadSeq) loading.value = false
    }
  }

  const ifMatch = () => ({ 'If-Match': `"${view.value?.live ?? 0}"` })

  // Writes run one at a time, each including its reload, so the next one reads
  // the fresh `view.live` for its If-Match.
  let queue: Promise<unknown> = Promise.resolve()
  function write(method: string, path: string, body?: unknown): Promise<ApplyResponse> {
    const run = queue.then(async () => {
      const res = await hubFetch(path, body === undefined ? { method, headers: ifMatch() } : jsonInit(method, body, ifMatch()))
      let out: ApplyResponse
      try {
        // settle reloads when the response carries a result.
        out = await settle(res, load)
      } catch (e) {
        await load()
        throw e
      }
      // The hub answered, so the view must reflect it: a 412 or 423 means the
      // live revision moved, and a 422 can follow a lost race.
      if (!out.result) await load()
      return out
    })
    queue = run.catch(() => undefined)
    return run
  }

  async function check(entry: object, id?: number, enabled?: boolean): Promise<CheckResult> {
    return expectJson(await hubFetch('/entries/check', jsonInit('POST', { entry, id, enabled })))
  }

  const add: ReturnType<typeof useHubEntries>['add'] = (entry, opts = {}) => write('POST', '/entries', { entry, ...opts })
  const replace: ReturnType<typeof useHubEntries>['replace'] = (id, entry, opts = {}) =>
    write('PUT', `/entries/${id}`, { entry, ...opts })
  // An empty message leaves the hub's default ("Delete listener edge"); DELETE and to-yaml then send no body.
  const msg = (message?: string) => (message ? { message } : {})
  const optional = (message?: string) => (message ? { message } : undefined)
  const remove = (id: number, message?: string) => write('DELETE', `/entries/${id}`, optional(message))
  const move = (id: number, position: number, message?: string) => write('POST', `/entries/${id}/move`, { position, ...msg(message) })
  const adopt = (index: number, message?: string) => write('POST', '/entries/adopt', { index, ...msg(message) })
  const toYaml = (id: number, message?: string) => write('POST', `/entries/${id}/to-yaml`, optional(message))

  const setSharing = (id: number, sharing: Sharing) => write('POST', `/entries/${id}/users`, sharing)

  const generate = (async (kind: GenerateKind | 'acme-terms' | 'amnezia-params', body?: object) =>
    expectJson(await hubFetch(`/generate/${kind}`, body ? jsonInit('POST', body) : { method: 'POST' }))) as Generate

  /** A listener's share links (spec 29). Reads only: no If-Match, no revision, never queued. */
  const share = async (id: number, body: ShareRequest): Promise<ShareResult> =>
    expectJson(await hubFetch(`/entries/${id}/share`, jsonInit('POST', body)))

  const shareCustom = async (index: number, body: ShareRequest): Promise<ShareResult> =>
    expectJson(await hubFetch('/entries/share', jsonInit('POST', { index, ...body }, ifMatch())))

  const clients = async () => expectJson<WireguardClientList>(await hubFetch('/wireguard-clients'))

  const prepareClient = async (entry: object, name: string, publicKey?: string) =>
    expectJson<PreparedClient>(await hubFetch('/wireguard-clients', jsonInit('POST', { entry, name, public_key: publicKey })))

  const done = async (res: Response) => {
    if (!res.ok) await expectJson(res)
  }
  const renameClient = async (publicKey: string, name: string) =>
    done(await hubFetch('/wireguard-clients', jsonInit('PUT', { public_key: publicKey, name })))

  const importClients = async (clients: ImportedClient[]) => done(await hubFetch('/wireguard-clients/import', jsonInit('POST', { clients })))

  return { view, loading, error, load, check, add, replace, remove, move, adopt, toYaml, setSharing, generate, share, shareCustom, clients, prepareClient, renameClient, importClients }
}
