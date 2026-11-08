import { onScopeDispose, shallowRef, watch } from 'vue'
import { fetchHubStatus } from '../lib/hub-api'
import { ApiRequestError } from '../lib/api-error'
import { noteHubStatus } from '../lib/app-update'
import { confirmSignedOut } from '../lib/session-expiry'
import { useSessionStore } from '../stores/session'

/** How often a visible, signed-in tab re-reads `/status` to notice a hub upgrade. */
export const UPDATE_POLL_MS = 60_000

/**
 * Hub mode: re-read `/status` while the tab is visible and signed in (every
 * `UPDATE_POLL_MS`, and at once when the tab comes back into view), and hand each reply
 * to `noteHubStatus`, which offers a reload when `admin_version` changed. Hidden tabs and
 * signed-out ones don't poll. A 401 goes through `confirmSignedOut`, the one session-expiry
 * path; any other failure (the hub restarting) waits for the next tick. Call it once, from
 * the shell.
 */
export function useHubUpdateWatch(intervalMs = UPDATE_POLL_MS): void {
  const session = useSessionStore()
  const visible = shallowRef(document.visibilityState === 'visible')
  let timer: ReturnType<typeof setInterval> | null = null
  let inFlight = false

  async function check(): Promise<void> {
    if (inFlight || !session.username) return
    inFlight = true
    try {
      noteHubStatus(await fetchHubStatus())
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 401) void confirmSignedOut()
    } finally {
      inFlight = false
    }
  }

  function stop(): void {
    if (timer !== null) clearInterval(timer)
    timer = null
  }

  const onVisibility = () => {
    visible.value = document.visibilityState === 'visible'
  }
  document.addEventListener('visibilitychange', onVisibility)

  watch(
    [visible, () => session.username],
    ([isVisible, user], prev) => {
      stop()
      if (!isVisible || !user) return
      // Coming back into view: the tab may have slept through an upgrade. Sign-in
      // already read /status (the session store), so that one needs no extra read.
      if (prev?.[0] === false) void check()
      timer = setInterval(() => void check(), intervalMs)
    },
    { immediate: true },
  )

  onScopeDispose(() => {
    stop()
    document.removeEventListener('visibilitychange', onVisibility)
  })
}
