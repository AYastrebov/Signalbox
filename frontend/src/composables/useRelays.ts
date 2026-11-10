import { shallowRef, watch, type Ref } from 'vue'
import { useApi } from './useApi'
import { useServerStore } from '../stores/server'
import type { StreamStatus } from './useStream'
import { relaysOf, type FlowRelay } from '../utils/flow'

/**
 * The Relay nodes of /proxies (a group's chain members, shoes 0.3.7), for the
 * route flow: a connection's `chains` lists a chain's hops and never its name
 * (spec 28 B9).
 *
 * Loaded as `useInbounds` loads the listeners: on mount, when the connections
 * stream (re)opens and when the config generation changes; a server switch
 * clears the list and drops an answer still in flight. A failure leaves the
 * list empty, and the flow then shows each chain by its last hop, as before.
 */
export function useRelays(generation: Ref<number | null>, streamStatus: Ref<StreamStatus>) {
  const { fetchProxies } = useApi()
  const serverStore = useServerStore()
  const relays = shallowRef<FlowRelay[]>([])
  let run = 0

  async function load() {
    const id = ++run
    try {
      const proxies = await fetchProxies()
      if (id === run) relays.value = relaysOf(proxies)
    } catch {
      if (id === run) relays.value = []
    }
  }

  watch(
    () => [serverStore.activeServerId, serverStore.activeServer?.url],
    () => {
      run++
      relays.value = []
    },
  )
  watch(streamStatus, (s, old) => {
    if (s === 'open' && old !== 'open') void load()
  })
  watch(generation, (g, old) => {
    if (g !== null && g !== old) void load()
  })
  void load()

  return { relays, reload: load }
}
