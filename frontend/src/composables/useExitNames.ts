import { shallowRef, watch, type Ref } from 'vue'
import { useApi } from './useApi'
import { useServerStore } from '../stores/server'
import type { StreamStatus } from './useStream'
import { defaultDirects } from '../utils/direct-routes'
import { relaysOf, type FlowRelay } from '../utils/flow'

/**
 * What /proxies says about the names in a connection's `chains`:
 * - `relays`, the Relay nodes (a group's chain members, shoes 0.3.7): `chains`
 *   lists a chain's hops and never its name (spec 28 B9);
 * - `defaults`, the names shoes gives listeners' default routes, which are
 *   DIRECT (utils/direct-routes.ts).
 *
 * Loaded as `useInbounds` loads the listeners: on mount, when the connections
 * stream (re)opens and when the config generation changes; a server switch
 * clears both and drops an answer still in flight. A failure leaves no relays,
 * and the flow then shows each chain by its last hop.
 */
export function useExitNames(generation: Ref<number | null>, streamStatus: Ref<StreamStatus>) {
  const { fetchProxies } = useApi()
  const serverStore = useServerStore()
  const relays = shallowRef<FlowRelay[]>([])
  const defaults = shallowRef<ReadonlySet<string>>(new Set())
  let run = 0

  async function load() {
    const id = ++run
    try {
      const proxies = await fetchProxies()
      if (id !== run) return
      relays.value = relaysOf(proxies)
      // A reload renumbers the names or drops them, and connections from before it keep the old
      // ones: a name that's gone means what it meant.
      const gone = [...defaults.value].filter((name) => !(name in proxies))
      defaults.value = new Set([...defaultDirects(proxies), ...gone])
    } catch {
      if (id === run) relays.value = []
    }
  }

  watch(
    () => [serverStore.activeServerId, serverStore.activeServer?.url],
    () => {
      run++
      relays.value = []
      defaults.value = new Set()
    },
  )
  watch(streamStatus, (s, old) => {
    if (s === 'open' && old !== 'open') void load()
  })
  watch(generation, (g, old) => {
    if (g !== null && g !== old) void load()
  })
  void load()

  return { relays, defaults, reload: load }
}
