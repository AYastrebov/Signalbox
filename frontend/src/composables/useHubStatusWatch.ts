import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { fetchHubStatus } from '../lib/hub-api'
import { ApiRequestError, isUnreachableError } from '../lib/api-error'
import { noteHubStatus } from '../lib/app-update'
import { forgetHubHealth, healthAsks, hubUnreachable, shoesTrouble } from '../lib/hub-health'
import { confirmSignedOut } from '../lib/session-expiry'
import { useSessionStore } from '../stores/session'
import { useStreamHealth } from './useStream'

/** How often a visible, signed-in tab re-reads `/status`. The hub answers it from memory. */
export const STATUS_POLL_MS = 15_000
/** The same while shoes is down or the hub doesn't answer: whoever watches wants to see it come back. */
export const DOWN_POLL_MS = 3_000

/**
 * Hub mode: re-read `/status` while the tab is visible and signed in, for two readers: the
 * health lines (`lib/hub-health.ts`, noted by `fetchHubStatus` itself) and `noteHubStatus`,
 * which offers a reload when `admin_version` changed. It reads on a timer, when the tab comes
 * back into view, when the controller's streams drop or return, and when `askHubHealth` is
 * called. Hidden tabs and signed-out ones don't poll. A 401 goes through `confirmSignedOut`, the
 * one session-expiry path; any other failure (the hub restarting) waits for the next tick. Call
 * it once, from the shell.
 */
export function useHubStatusWatch(): void {
  const session = useSessionStore()
  const visible = shallowRef(document.visibilityState === 'visible')
  const on = computed(() => visible.value && !!session.username)
  let timer: ReturnType<typeof setInterval> | null = null
  let inFlight = false
  /** Asked again while a read was on its way: that answer may be from before. */
  let again = false

  async function check(): Promise<void> {
    if (!on.value) return
    if (inFlight) {
      again = true
      return
    }
    inFlight = true
    try {
      noteHubStatus(await fetchHubStatus())
    } catch (e) {
      // No answer at all is noted where the request is made (lib/hub-api.ts).
      if (!isUnreachableError(e)) forgetHubHealth()
      if (e instanceof ApiRequestError && e.status === 401) void confirmSignedOut()
    } finally {
      inFlight = false
    }
    if (again) {
      again = false
      void check()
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
    [on, () => hubUnreachable.value || shoesTrouble.value === 'down'],
    ([isOn, down]) => {
      stop()
      if (isOn) timer = setInterval(() => void check(), down ? DOWN_POLL_MS : STATUS_POLL_MS)
    },
    { immediate: true },
  )
  // Coming back into view: the tab may have slept through an upgrade or a crash. Sign-in
  // already read /status (the session store), so that one needs no extra read.
  watch(visible, (isVisible) => isVisible && void check())
  watch(() => session.username, (user) => user || forgetHubHealth())

  // shoes taking its streams down is how most of its exits show first.
  const { health } = useStreamHealth()
  watch(health, (now, was) => {
    if (now === 'reconnecting' || (now === 'live' && was !== 'connecting' && was !== 'idle')) void check()
  })
  watch(healthAsks, () => void check())

  onScopeDispose(() => {
    stop()
    document.removeEventListener('visibilitychange', onVisibility)
  })
}
