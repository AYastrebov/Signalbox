import { useServerStore, AuthLockedError } from '../stores/server'
import router from '../router'
import { getAppMode, hubApiBase } from './app-mode'

/**
 * Where a server's controller lives, shared by REST (useApi) and streams
 * (useStream) so both always target the same host. A path-only or empty URL
 * resolves against the page origin, the same way fetch() would.
 */
export async function resolveEndpoint(serverId?: string): Promise<{ base: string; token: string | null }> {
  if (getAppMode() === 'hub') {
    return { base: `${hubApiBase()}/hosts/local/controller`, token: null }
  }
  const serverStore = useServerStore()
  const token = await serverStore.getResolvedToken(serverId)
  const raw = serverStore.getResolvedUrl(serverId) || window.location.origin
  const base = new URL(raw, window.location.origin).toString().replace(/\/+$/, '')
  return { base, token }
}

export function redirectToUnlock() {
  router.push({ name: 'unlock', query: { redirect: router.currentRoute.value.fullPath } })
}

export { AuthLockedError }
