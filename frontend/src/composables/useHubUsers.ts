import { onScopeDispose, readonly, shallowRef } from 'vue'
import { hubFetch } from '../lib/hub-api'
import { useHubReturn } from './useHubReturn'
import { errorFrom, expectJson } from '../lib/hub-apply'
import type { BulkChange, QuotaLimit, User, UserList } from '../types/hub'

/** What the operator says about a user. */
export type UserDetails = Pick<User, 'name' | 'note' | 'enabled' | 'expires_at' | 'access'> & { quota: QuotaLimit | null }

/** Someone whose quota is used up is enabled, as far as the operator goes. */
export const detailsOf = ({ name, note, enabled, disabled, expires_at, access, quota }: User): UserDetails => ({
  name,
  note,
  enabled: enabled || disabled === 'quota',
  expires_at,
  access,
  quota: quota && { bytes: quota.bytes, reset: quota.reset },
})

/** While a change is on its way to shoes; otherwise often enough to see someone expire or run out of quota. */
const PENDING_MS = 1000
const IDLE_MS = 30_000

/**
 * The hub's users (spec 31), kept up to date while the component is there. The hub answers a change
 * at once and applies it a moment later; `list.apply` says how that went. The changes throw what the
 * hub refused.
 */
export function useHubUsers() {
  const list = shallowRef<UserList | null>(null)
  const error = shallowRef<string | null>(null)

  let seq = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let gone = false
  async function load(): Promise<void> {
    const mine = ++seq
    clearTimeout(timer)
    try {
      const next = await expectJson<UserList>(await hubFetch('/users'))
      if (mine !== seq) return
      list.value = next
      error.value = null
    } catch (e) {
      if (mine !== seq) return
      error.value = e instanceof Error ? e.message : String(e)
    }
    if (!gone) timer = setTimeout(load, list.value?.apply.state === 'pending' ? PENDING_MS : IDLE_MS)
  }
  onScopeDispose(() => {
    gone = true
    seq++
    clearTimeout(timer)
  })
  void load()
  useHubReturn(error, load)

  async function send(method: string, path: string, body?: object): Promise<Response> {
    const res = await hubFetch(path, body ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { method })
    if (!res.ok) {
      const refused = await errorFrom(res)
      // Someone else's change may be why.
      await load()
      throw refused
    }
    await load()
    return res
  }

  return {
    list: readonly(list) as typeof list,
    error: readonly(error),
    /** Reads the list again: after a change made elsewhere, such as a listener's sharing. */
    reload: load,
    add: async (details: UserDetails) => (await (await send('POST', '/users', details)).json()) as User,
    update: async (id: string, details: UserDetails) => void (await send('PUT', `/users/${id}`, details)),
    /** New keys and passwords everywhere: what they had stops working. */
    rotate: async (id: string) => void (await send('POST', `/users/${id}/rotate`)),
    /** Does one thing to several users; how many it changed. */
    changeAll: async (users: string[], change: BulkChange) => ((await (await send('POST', '/users/bulk', { users, change })).json()) as { changed: number }).changed,
    remove: async (id: string) => void (await send('DELETE', `/users/${id}`)),
  }
}
