import { shallowRef } from 'vue'
import type { Ref } from 'vue'
import type { ApplyResponse } from './useHubConfig'

/** The confirm-time check was superseded and nothing newer answered. The dialog translates it when it renders. */
export class CheckInterruptedError extends Error {
  constructor() {
    super('The check was interrupted')
    this.name = 'CheckInterruptedError'
  }
}

export type ReviewPhase = 'idle' | 'checking' | 'reloading' | 'done'

/**
 * State for one ReviewDialog: whether it is open, how far a confirmed request
 * has got, and what came back. `submit` runs the request and keeps the dialog
 * on its outcome; a thrown request error is shown as `error` and the dialog
 * goes back to waiting for a confirmation.
 */
export function useReviewDialog(): {
  open: Ref<boolean>
  phase: Ref<ReviewPhase>
  outcome: Ref<ApplyResponse | null>
  error: Ref<string | null>
  /** `interrupted` when `error` is a CheckInterruptedError (shown translated, without "request failed"). */
  errorKind: Ref<'interrupted' | null>
  show(): void
  close(): void
  submit(run: () => Promise<ApplyResponse | null>, initial?: 'checking' | 'reloading'): Promise<ApplyResponse | null>
} {
  const open = shallowRef(false)
  const phase = shallowRef<ReviewPhase>('idle')
  const outcome = shallowRef<ApplyResponse | null>(null)
  const error = shallowRef<string | null>(null)
  const errorKind = shallowRef<'interrupted' | null>(null)

  function show() {
    phase.value = 'idle'
    outcome.value = null
    error.value = null
    errorKind.value = null
    open.value = true
  }

  function close() {
    open.value = false
  }

  async function submit(run: () => Promise<ApplyResponse | null>, initial: 'checking' | 'reloading' = 'checking') {
    error.value = null
    errorKind.value = null
    outcome.value = null
    phase.value = initial
    try {
      const res = await run()
      outcome.value = res
      phase.value = res ? 'done' : 'idle'
      return res
    } catch (e) {
      phase.value = 'idle'
      error.value = e instanceof Error ? e.message : String(e)
      errorKind.value = e instanceof CheckInterruptedError ? 'interrupted' : null
      return null
    }
  }

  return { open, phase, outcome, error, errorKind, show, close, submit }
}
