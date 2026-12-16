import { computed, shallowRef, watch, type Ref } from 'vue'
import { useApi } from './useApi'
import { hubFetch } from '../lib/hub-api'
import { expectJson } from '../lib/hub-apply'
import { useServerStore } from '../stores/server'
import { useSessionStore } from '../stores/session'
import type { StreamStatus } from './useStream'
import type { Connection, Proxy } from '../types/api'
import type { EntriesView } from '../types/hub'
import { AUTO_NAME, DIRECT, defaultDirects } from '../utils/direct-routes'
import { relaysOf, type FlowRelay } from '../utils/flow'
import { shownRoutes, singleServers } from '../utils/shown-routes'

/**
 * What the names in a connection's `chains` mean, for the pages that show connections:
 * - `relays`, the Relay nodes (a group's chain members, shoes 0.3.7): `chains`
 *   lists a chain's hops and never its name (spec 28 B9);
 * - `shown`, connections with their routes in the operator's words (utils/shown-routes.ts), and
 *   `nameOf`, the same for one name, such as a link's `?exit=`.
 *
 * /proxies says it all but what a server nobody named is. Its address is in the hub's config, which is
 * read only when there is such a server; direct mode has no config and keeps the controller's name.
 *
 * Loaded as `useInbounds` loads the listeners: on mount, when the connections
 * stream (re)opens and when the config generation changes; a server switch
 * clears everything and drops an answer still in flight. A failure leaves no relays,
 * and the flow then shows each chain by its last hop.
 */
export function useExitNames(generation: Ref<number | null>, streamStatus: Ref<StreamStatus>) {
  const { fetchProxies } = useApi()
  const serverStore = useServerStore()
  const session = useSessionStore()
  const found = shallowRef<FlowRelay[]>([])
  const defaults = shallowRef<ReadonlySet<string>>(new Set())
  const singles = shallowRef<ReadonlyMap<string, string>>(new Map())
  const servers = shallowRef<ReadonlyMap<number, ReadonlyMap<string, string>>>(new Map())
  let run = 0
  /** The stream opened again: another shoes may answer, which counts its generations from 1. */
  let reopened = false

  async function load() {
    const id = ++run
    const at = generation.value
    try {
      const proxies = await fetchProxies()
      if (id !== run) return
      found.value = relaysOf(proxies)
      singles.value = singleServers(proxies)
      // A reload renumbers the names or drops them, and connections from before it keep the old
      // ones: a name that's gone means what it meant.
      const gone = [...defaults.value].filter((name) => !(name in proxies))
      defaults.value = new Set([...defaultDirects(proxies), ...gone])
      if (reopened) servers.value = new Map()
      reopened = false
      if (at !== null && session.features.includes('forms-exits') && hasUnnamed(proxies)) await loadServers(id, at, proxies)
    } catch {
      if (id === run) found.value = []
    }
  }

  const hasUnnamed = (proxies: Record<string, Proxy>) =>
    Object.values(proxies).some((p) => AUTO_NAME.test(p.name) && p.type !== 'Direct' && !singles.value.has(p.name))

  /** Without an answer the servers keep the controller's names. */
  async function loadServers(id: number, at: number, proxies: Record<string, Proxy>) {
    try {
      const [{ serverNames }, view] = await Promise.all([import('../utils/server-names'), hubFetch('/entries').then((r) => expectJson<EntriesView>(r))])
      if (id === run) servers.value = new Map([...servers.value, [at, serverNames(view.rows, proxies)]])
    } catch {
      // Nothing to say: the route still shows, by the names it had.
    }
  }

  watch(
    () => [serverStore.activeServerId, serverStore.activeServer?.url],
    () => {
      run++
      found.value = []
      defaults.value = new Set()
      singles.value = new Map()
      servers.value = new Map()
    },
  )
  watch(streamStatus, (s, old) => {
    if (s !== 'open' || old === 'open') return
    reopened = true
    void load()
  })
  watch(generation, (g, old) => {
    if (g !== null && g !== old) void load()
  })
  void load()

  /** The names that go by the config that runs now. */
  const current = computed(() => servers.value.get(generation.value ?? -1))
  const relays = computed(() => {
    const names = current.value
    if (!names?.size) return found.value
    // A hop can be a pool, `pool[client-5-6 | client-5-7]`.
    return found.value.map((r) => ({ ...r, hops: r.hops.map((h) => h.replace(/client-\d+-\d+/g, (n) => names.get(n) ?? n)) }))
  })

  return {
    relays,
    shown: (connections: Connection[]) => shownRoutes(connections, { defaults: defaults.value, singles: singles.value, servers: servers.value }),
    nameOf: (name: string) => singles.value.get(name) ?? (defaults.value.has(name) ? DIRECT : (current.value?.get(name) ?? name)),
    reload: load,
  }
}
