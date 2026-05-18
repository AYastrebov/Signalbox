import { shallowRef, onScopeDispose } from 'vue'

// Module-level ticker so all consumers share one timer. The ref ticks at the
// configured interval and pauses entirely when no consumer is mounted.
const now = shallowRef(Date.now())

let timer: ReturnType<typeof setInterval> | null = null
let consumers = 0
let currentInterval = 0

function start(intervalMs: number) {
  if (timer) clearInterval(timer)
  currentInterval = intervalMs
  now.value = Date.now()
  timer = setInterval(() => {
    now.value = Date.now()
  }, intervalMs)
}

function stop() {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  currentInterval = 0
}

/**
 * Returns a reactive `now` (ms epoch) that ticks every `intervalMs`. Use to
 * make time-derived display (handshake age, online/offline flag) re-evaluate
 * on a clock, not just on data changes.
 *
 * The ticker auto-stops when the last consumer unmounts.
 */
export function useNow(intervalMs = 30_000) {
  consumers++
  if (consumers === 1 || intervalMs < currentInterval || currentInterval === 0) {
    start(intervalMs)
  }

  onScopeDispose(() => {
    consumers--
    if (consumers === 0) stop()
  })

  return now
}
