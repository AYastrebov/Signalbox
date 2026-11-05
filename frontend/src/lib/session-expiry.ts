import router from '../router'
import { useSessionStore } from '../stores/session'

/**
 * Hub mode: re-check the session after a 401 or a dropped socket. Returns true
 * only when the sidecar confirmed we are signed out (and sends the user to the
 * login view with a way back). A failed check means the hub may be restarting,
 * which is not the same as signed out, so it returns false.
 */
export async function confirmSignedOut(): Promise<boolean> {
  let signedIn: boolean
  try {
    signedIn = await useSessionStore().refresh()
  } catch {
    return false
  }
  if (signedIn) return false
  // Entry drafts stay: they are per user, so whoever signs in gets only their own back.
  const current = router.currentRoute.value
  if (current.name !== 'login') {
    router.push({ name: 'login', query: { redirect: current.fullPath } })
  }
  return true
}
