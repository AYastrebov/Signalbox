import { computed, shallowRef } from 'vue'
import type { CertificateSummary, ConfigStatus, LastExit, ShoesStatus } from '../types/hub'

// Hub mode: what the last `/status` said about the server itself, for the lines above every page
// (`components/common/HubHealth.vue`). `fetchHubStatus` notes each reply here, whoever asked;
// `useHubStatusWatch` asks on a timer, and at once when `askHubHealth` says something may have moved.

const shoes = shallowRef<Partial<ShoesStatus> | null>(null)

/** The hub didn't answer, and hasn't since: `/status` is asked often until it does. */
export const hubUnreachable = shallowRef(false)

/** panel.shoes.yaml on disk isn't the file the hub wrote: every apply is refused until that's settled. */
export const fileDrifted = shallowRef(false)

/**
 * `down`: shoes exited by itself and hasn't come back (it may be starting again right now).
 * `restarted`: it did that and runs again, from a hub older than `last_exit`, which forgets
 * after a minute without another exit.
 * A restart the hub was asked for counts no failed run, so it's neither.
 */
export const shoesTrouble = computed<'down' | 'restarted' | null>(() => {
  const s = shoes.value
  if (!s?.restarts) return null
  if (s.state !== 'ready') return 'down'
  return s.last_exit === undefined ? 'restarted' : null
})

const DISMISSED_KEY = 'shoes-panel:dismissed-stop'
function readDismissed(): number {
  try {
    return Number(localStorage.getItem(DISMISSED_KEY)) || 0
  } catch {
    return 0
  }
}
/** When the stop was that this browser has seen enough of. */
const dismissedStop = shallowRef(readDismissed())

/** How shoes last stopped by itself, for a day after, while it runs and until that's dismissed. */
export const lastStop = computed<LastExit | null>(() => {
  const s = shoes.value
  if (!s?.last_exit || s.state === 'exited' || shoesTrouble.value === 'down') return null
  return s.last_exit.last_day > 0 && s.last_exit.at > dismissedStop.value ? s.last_exit : null
})

/** Until shoes stops by itself again. */
export function dismissStop(): void {
  dismissedStop.value = shoes.value?.last_exit?.at ?? dismissedStop.value
  try {
    localStorage.setItem(DISMISSED_KEY, String(dismissedStop.value))
  } catch {
    // Private mode: it stays away for this visit.
  }
}

/** shoes' last words before it exited, when it's down. */
export const shoesError = computed(() => (shoesTrouble.value === 'down' ? (shoes.value?.last_error ?? null) : null))

/** The certificates that expired or will soon, as the hub last read them (spec 36). Null when none did, or the hub is older. */
export const certificateTrouble = shallowRef<(NonNullable<CertificateSummary['worst']> & { others: number }) | null>(null)

export function noteHubHealth(status: { shoes?: Partial<ShoesStatus>; config?: Pick<ConfigStatus, 'drift'>; certificates?: CertificateSummary | null }): void {
  hubUnreachable.value = false
  shoes.value = status.shoes ?? null
  const c = status.certificates
  certificateTrouble.value = c?.worst ? { ...c.worst, others: c.expired + c.soon - 1 } : null
  fileDrifted.value = status.config?.drift ?? false
}

/** A request to the hub got no answer. */
export function noteHubUnreachable(): void {
  forgetHubHealth()
  hubUnreachable.value = true
}

/** The hub couldn't say, or nobody is signed in: what it said before may not hold any more. */
export function forgetHubHealth(): void {
  hubUnreachable.value = false
  shoes.value = null
  fileDrifted.value = false
  certificateTrouble.value = null
}

/** Counts the times something asked for a fresh reading. */
export const healthAsks = shallowRef(0)

/** An apply finished or was refused for drift: read `/status` now rather than at the next tick. */
export function askHubHealth(): void {
  healthAsks.value++
}
