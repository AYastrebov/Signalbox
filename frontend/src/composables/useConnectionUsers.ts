import { computed, watch } from 'vue'
import { useSessionStore } from '../stores/session'
import type { Connection } from '../types/api'
import { userFinder } from '../utils/connection-users'
import { useHubUsers } from './useHubUsers'

/**
 * Whose the connections are. Only a hub with the `users` feature knows: elsewhere nothing is asked
 * and everything is nobody's.
 */
export function useConnectionUsers(connections: () => readonly Connection[]) {
  const hub = useSessionStore().features.includes('users') ? useHubUsers() : null
  const users = computed(() => hub?.list.value?.users ?? [])
  const find = computed(() => userFinder(users.value))

  // Someone added since the list was read: read it again, once for each place that has nobody.
  const asked = new Set<string>()
  watch([connections, find], ([list]) => {
    if (!hub?.list.value) return
    const before = asked.size
    for (const c of list) if (c.seat !== undefined && !find.value(c)) asked.add(`${c.metadata.inboundName}/${c.seat}`)
    if (asked.size > before) void hub.reload()
  })

  return {
    find,
    /** Their names by id, in the hub's order. */
    names: computed<ReadonlyMap<string, string>>(() => new Map(users.value.map((u) => [u.id, u.name]))),
    /** The first answer is still to come. */
    loading: computed(() => !!hub && !hub.list.value && !hub.error.value),
    /** Why there are no users to tell apart. */
    error: computed(() => (hub?.list.value ? null : (hub?.error.value ?? null))),
  }
}
