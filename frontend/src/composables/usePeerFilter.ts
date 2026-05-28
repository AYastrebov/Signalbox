import { computed, toValue } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { PeerInfo, PeerStat } from '../types/api'
import { isOnline } from '../utils/format'
import type { MaybeRefOrGetter } from 'vue'

export type SortKey = 'handshake' | 'name' | 'rx' | 'tx' | 'address'
export type StatusFilter = 'all' | 'online' | 'offline' | 'never'

function matchesQuery(peer: PeerInfo, q: string): boolean {
  if (!q) return true
  const needle = q.toLowerCase()
  return (
    peer.name.toLowerCase().includes(needle) ||
    peer.id.toLowerCase().includes(needle) ||
    peer.public_key.toLowerCase().includes(needle) ||
    (peer.address ?? '').toLowerCase().includes(needle)
  )
}

function matchesStatus(
  peer: PeerInfo,
  status: StatusFilter,
  statsByKey: Map<string, PeerStat>,
  now: number,
): boolean {
  if (status === 'all') return true
  const stat = statsByKey.get(peer.public_key)
  const handshake = stat?.latest_handshake
  if (status === 'never') return !handshake
  const online = isOnline(handshake, now)
  if (status === 'online') return online
  // offline = has handshake but not online
  return !!handshake && !online
}

function comparator(
  sort: SortKey,
  statsByKey: Map<string, PeerStat>,
): (a: PeerInfo, b: PeerInfo) => number {
  return (a, b) => {
    const sa = statsByKey.get(a.public_key)
    const sb = statsByKey.get(b.public_key)

    let result = 0
    switch (sort) {
      case 'handshake': {
        const ha = sa?.latest_handshake ? new Date(sa.latest_handshake).getTime() : 0
        const hb = sb?.latest_handshake ? new Date(sb.latest_handshake).getTime() : 0
        result = hb - ha // most recent first
        break
      }
      case 'name':
        result = a.name.localeCompare(b.name)
        break
      case 'rx':
        result = (sb?.transfer_rx ?? 0) - (sa?.transfer_rx ?? 0)
        break
      case 'tx':
        result = (sb?.transfer_tx ?? 0) - (sa?.transfer_tx ?? 0)
        break
      case 'address':
        result = (a.address ?? '').localeCompare(b.address ?? '')
        break
    }

    if (result === 0) {
      result = a.id.localeCompare(b.id)
    }
    return result
  }
}

export function usePeerFilter(
  peers: MaybeRefOrGetter<PeerInfo[]>,
  statsByKey: MaybeRefOrGetter<Map<string, PeerStat>>,
  now: MaybeRefOrGetter<number> = () => Date.now(),
) {
  const route = useRoute()
  const router = useRouter()

  const q = computed(() => (route.query.q as string) ?? '')
  const sort = computed<SortKey>(() => (route.query.sort as SortKey) ?? 'handshake')
  const status = computed<StatusFilter>(() => (route.query.status as StatusFilter) ?? 'all')

  const filtered = computed(() => {
    const list = toValue(peers)
    const stats = toValue(statsByKey)
    const n = toValue(now)
    return list
      .filter((p) => matchesQuery(p, q.value))
      .filter((p) => matchesStatus(p, status.value, stats, n))
      .sort(comparator(sort.value, stats))
  })

  const counts = computed(() => {
    const list = toValue(peers)
    const stats = toValue(statsByKey)
    const n = toValue(now)
    return {
      all: list.length,
      online: list.filter((p) => isOnline(stats.get(p.public_key)?.latest_handshake, n)).length,
      offline: list.filter(
        (p) => {
          const hs = stats.get(p.public_key)?.latest_handshake
          return !!hs && !isOnline(hs, n)
        },
      ).length,
      never: list.filter((p) => !stats.get(p.public_key)?.latest_handshake).length,
    }
  })

  function setQuery(patch: Partial<{ q: string; sort: SortKey; status: StatusFilter }>) {
    router.replace({ query: { ...route.query, ...patch } })
  }

  return { q, sort, status, filtered, counts, setQuery }
}
