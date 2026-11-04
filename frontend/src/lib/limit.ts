/**
 * A tiny concurrency limiter: at most `max` tasks run at once, the rest wait
 * in FIFO order. shoes runs at most 16 probes at once, and the panel keeps
 * its own latency tests to half of that (spec 19).
 */
export function createLimiter(max: number) {
  let running = 0
  const queue: Array<() => void> = []

  function next() {
    if (running >= max) return
    const start = queue.shift()
    if (start) start()
  }

  function run<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      queue.push(() => {
        running++
        task()
          .then(resolve, reject)
          .finally(() => {
            running--
            next()
          })
      })
      next()
    })
  }

  return {
    run,
    get running() {
      return running
    },
    get pending() {
      return queue.length
    },
  }
}
