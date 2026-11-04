import { shallowRef, watch, type Ref } from 'vue'
import { useApi } from './useApi'

/**
 * Listener names from /rules (`shoes.inbound`), so idle listeners can be drawn.
 * Refetched when the config generation changes, since a reload can add or
 * remove listeners. `generation` is the newest `shoesGeneration` seen on connections.
 */
export function useInbounds(generation: Ref<number | null>) {
  const { fetchRules } = useApi()
  const inbounds = shallowRef<string[]>([])
  const error = shallowRef<string | null>(null)
  let run = 0

  async function load() {
    const id = ++run
    try {
      const rules = await fetchRules()
      if (id !== run) return
      inbounds.value = [...new Set(rules.map((r) => r.shoes?.inbound).filter((n): n is string => !!n))]
      error.value = null
    } catch (e) {
      if (id === run) error.value = (e as Error).message
    }
  }

  watch(
    generation,
    (g, old) => {
      // Load on mount, and again whenever a new generation shows up: a reload,
      // a server switch or a reconnect (state resets to null, then fills in).
      if (old === undefined || (g !== null && g !== old)) void load()
    },
    { immediate: true },
  )

  return { inbounds, error, reload: load }
}
