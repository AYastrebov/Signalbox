import { shallowRef, watch, type Ref } from 'vue'
import { useApi } from './useApi'
import { useServerStore } from '../stores/server'
import type { StreamStatus } from './useStream'

/**
 * Listener names from /rules (`shoes.inbound`), so idle listeners can be drawn.
 *
 * Loaded on mount, whenever the connections stream (re)opens (a reconnect or
 * a server switch, even one with no traffic to carry a generation), and when
 * the config generation changes (a reload can add or remove listeners).
 * Switching servers clears the old list at once and drops any answer still
 * in flight from the old server.
 */
export function useInbounds(generation: Ref<number | null>, streamStatus: Ref<StreamStatus>) {
  const { fetchRules } = useApi()
  const serverStore = useServerStore()
  const inbounds = shallowRef<string[]>([])
  /** The controller has said which there are: until then, none says nothing. */
  const loaded = shallowRef(false)
  const error = shallowRef<string | null>(null)
  let run = 0

  async function load() {
    const id = ++run
    try {
      const rules = await fetchRules()
      if (id !== run) return
      inbounds.value = [...new Set(rules.map((r) => r.shoes?.inbound).filter((n): n is string => !!n))]
      loaded.value = true
      error.value = null
    } catch (e) {
      if (id === run) error.value = (e as Error).message
    }
  }

  watch(
    () => [serverStore.activeServerId, serverStore.activeServer?.url],
    () => {
      run++
      inbounds.value = []
      loaded.value = false
      error.value = null
    },
  )

  watch(streamStatus, (s, old) => {
    if (s === 'open' && old !== 'open') void load()
  })

  // Any new generation, the first one included: shoes can reload its config
  // before the first connection arrives, while the stream stays open.
  watch(generation, (g, old) => {
    if (g !== null && g !== old) void load()
  })

  void load()

  return { inbounds, loaded, error, reload: load }
}
