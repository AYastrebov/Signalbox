/**
 * A tiny concurrency limiter: at most `max` slots in use at once, the rest
 * wait in FIFO order. A task can take several slots (a group latency test
 * makes shoes probe each member). shoes runs at most 16 probes at once, and
 * the panel keeps its own latency tests to half of that (spec 19).
 */
export function createLimiter(max: number) {
  let used = 0
  const queue: Array<{ weight: number; start: () => void }> = []

  function next() {
    // FIFO: the head waits until it fits, so a heavy task can't be starved.
    while (queue.length && used + queue[0].weight <= max) queue.shift()!.start()
  }

  /** Run `task` once `weight` slots (clamped to 1..max) are free. */
  function run<T>(task: () => Promise<T>, weight = 1): Promise<T> {
    const w = Math.min(Math.max(1, Math.ceil(weight)), max)
    return new Promise<T>((resolve, reject) => {
      queue.push({
        weight: w,
        start: () => {
          used += w
          let p: Promise<T>
          try {
            p = task()
          } catch (e) {
            p = Promise.reject(e)
          }
          p.then(resolve, reject).finally(() => {
            used -= w
            next()
          })
        },
      })
      next()
    })
  }

  return {
    run,
    /** Slots in use. */
    get running() {
      return used
    },
    get pending() {
      return queue.length
    },
  }
}
