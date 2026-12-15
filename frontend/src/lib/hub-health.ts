import { computed, shallowRef } from 'vue'
import type { ConfigStatus, ShoesStatus } from '../types/hub'

// Hub mode: what the last `/status` said about the server itself, for the lines above every page
// (`components/common/HubHealth.vue`). `fetchHubStatus` notes each reply here, whoever asked;
// `useHubStatusWatch` asks on a timer, and at once when `askHubHealth` says something may have moved.

const shoes = shallowRef<Partial<ShoesStatus> | null>(null)

/** panel.shoes.yaml on disk isn't the file the hub wrote: every apply is refused until that's settled. */
export const fileDrifted = shallowRef(false)

/**
 * `down`: shoes exited by itself and hasn't come back (it may be starting again right now).
 * `restarted`: it did that and runs again; the hub forgets after a minute without another exit.
 * A restart the hub was asked for counts no failed run, so it's neither.
 */
export const shoesTrouble = computed<'down' | 'restarted' | null>(() => {
  const s = shoes.value
  if (!s?.restarts) return null
  return s.state === 'ready' ? 'restarted' : 'down'
})

/** shoes' last words before it exited, when it's down. */
export const shoesError = computed(() => (shoesTrouble.value === 'down' ? (shoes.value?.last_error ?? null) : null))

export function noteHubHealth(status: { shoes?: Partial<ShoesStatus>; config?: Pick<ConfigStatus, 'drift'> }): void {
  shoes.value = status.shoes ?? null
  fileDrifted.value = status.config?.drift ?? false
}

/** The hub didn't answer, or nobody is signed in: what it said before may not hold any more. */
export function forgetHubHealth(): void {
  shoes.value = null
  fileDrifted.value = false
}

/** Counts the times something asked for a fresh reading. */
export const healthAsks = shallowRef(0)

/** An apply finished or was refused for drift: read `/status` now rather than at the next tick. */
export function askHubHealth(): void {
  healthAsks.value++
}
