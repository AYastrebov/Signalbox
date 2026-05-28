import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed } from 'vue'
import { usePeerFilter, type SortKey, type StatusFilter } from '../usePeerFilter'
import type { PeerInfo, PeerStat } from '../../types/api'

const mockPush = vi.fn()
const mockReplace = vi.fn()

let routeQuery: Record<string, string> = {}

vi.mock('vue-router', () => ({
  useRoute: () => ({
    get query() {
      return routeQuery
    },
  }),
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
  }),
}))

function createPeer(id: string, overrides: Partial<PeerInfo> = {}): PeerInfo {
  return {
    id,
    name: `Peer ${id}`,
    public_key: `pk_${id}`,
    address: `10.0.0.${id.slice(-1) || '1'}`,
    has_config: true,
    has_qr: true,
    ...overrides,
  }
}

function createStat(publicKey: string, overrides: Partial<PeerStat> = {}): PeerStat {
  return {
    public_key: publicKey,
    transfer_rx: 0,
    transfer_tx: 0,
    ...overrides,
  }
}

describe('usePeerFilter', () => {
  beforeEach(() => {
    routeQuery = {}
    mockPush.mockClear()
    mockReplace.mockClear()
  })

  const peers = ref<PeerInfo[]>([
    createPeer('alice', { name: 'Alice', address: '10.0.0.1' }),
    createPeer('bob', { name: 'Bob', address: '10.0.0.2' }),
    createPeer('charlie', { name: 'Charlie', address: '10.0.0.3' }),
  ])

  const statsByKey = computed<Map<string, PeerStat>>(() => {
    const map = new Map<string, PeerStat>()
    map.set('pk_alice', createStat('pk_alice', {
      latest_handshake: new Date(Date.now() - 30_000).toISOString(),
      transfer_rx: 1024,
      transfer_tx: 512,
    }))
    map.set('pk_bob', createStat('pk_bob', {
      latest_handshake: new Date(Date.now() - 300_000).toISOString(), // 5 min ago = offline
      transfer_rx: 2048,
      transfer_tx: 256,
    }))
    // Charlie has no stats => never
    return map
  })

  const now = ref(Date.now())

  it('returns all peers by default', () => {
    const { filtered } = usePeerFilter(peers, statsByKey, now)
    expect(filtered.value).toHaveLength(3)
  })

  it('filters by query (name)', () => {
    routeQuery = { q: 'ali' }
    const { filtered } = usePeerFilter(peers, statsByKey, now)
    expect(filtered.value).toHaveLength(1)
    expect(filtered.value[0].name).toBe('Alice')
  })

  it('filters by query (id)', () => {
    routeQuery = { q: 'bob' }
    const { filtered } = usePeerFilter(peers, statsByKey, now)
    expect(filtered.value).toHaveLength(1)
    expect(filtered.value[0].id).toBe('bob')
  })

  it('filters by query (public key)', () => {
    routeQuery = { q: 'pk_charlie' }
    const { filtered } = usePeerFilter(peers, statsByKey, now)
    expect(filtered.value).toHaveLength(1)
    expect(filtered.value[0].id).toBe('charlie')
  })

  it('filters by query (address)', () => {
    routeQuery = { q: '10.0.0.2' }
    const { filtered } = usePeerFilter(peers, statsByKey, now)
    expect(filtered.value).toHaveLength(1)
    expect(filtered.value[0].id).toBe('bob')
  })

  it('filters by query case-insensitively', () => {
    routeQuery = { q: 'ALICE' }
    const { filtered } = usePeerFilter(peers, statsByKey, now)
    expect(filtered.value).toHaveLength(1)
    expect(filtered.value[0].name).toBe('Alice')
  })

  it('filters by online status', () => {
    routeQuery = { status: 'online' as StatusFilter }
    const { filtered } = usePeerFilter(peers, statsByKey, now)
    expect(filtered.value).toHaveLength(1)
    expect(filtered.value[0].id).toBe('alice')
  })

  it('filters by offline status', () => {
    routeQuery = { status: 'offline' as StatusFilter }
    const { filtered } = usePeerFilter(peers, statsByKey, now)
    expect(filtered.value).toHaveLength(1)
    expect(filtered.value[0].id).toBe('bob')
  })

  it('filters by never status', () => {
    routeQuery = { status: 'never' as StatusFilter }
    const { filtered } = usePeerFilter(peers, statsByKey, now)
    expect(filtered.value).toHaveLength(1)
    expect(filtered.value[0].id).toBe('charlie')
  })

  it('sorts by name A→Z', () => {
    routeQuery = { sort: 'name' as SortKey }
    const { filtered } = usePeerFilter(peers, statsByKey, now)
    expect(filtered.value.map((p) => p.name)).toEqual(['Alice', 'Bob', 'Charlie'])
  })

  it('sorts by handshake descending', () => {
    routeQuery = { sort: 'handshake' as SortKey }
    const { filtered } = usePeerFilter(peers, statsByKey, now)
    // Alice most recent, Bob older, Charlie never
    expect(filtered.value.map((p) => p.id)).toEqual(['alice', 'bob', 'charlie'])
  })

  it('sorts by rx descending', () => {
    routeQuery = { sort: 'rx' as SortKey }
    const { filtered } = usePeerFilter(peers, statsByKey, now)
    expect(filtered.value.map((p) => p.id)).toEqual(['bob', 'alice', 'charlie'])
  })

  it('sorts by tx descending', () => {
    routeQuery = { sort: 'tx' as SortKey }
    const { filtered } = usePeerFilter(peers, statsByKey, now)
    expect(filtered.value.map((p) => p.id)).toEqual(['alice', 'bob', 'charlie'])
  })

  it('sorts by address A→Z', () => {
    routeQuery = { sort: 'address' as SortKey }
    const { filtered } = usePeerFilter(peers, statsByKey, now)
    expect(filtered.value.map((p) => p.id)).toEqual(['alice', 'bob', 'charlie'])
  })

  it('computes counts correctly', () => {
    const { counts } = usePeerFilter(peers, statsByKey, now)
    expect(counts.value).toEqual({ all: 3, online: 1, offline: 1, never: 1 })
  })

  it('combines search + filter + sort', () => {
    routeQuery = { q: 'a', status: 'online' as StatusFilter, sort: 'name' as SortKey }
    const { filtered } = usePeerFilter(peers, statsByKey, now)
    // Alice matches 'a', is online; Charlie matches 'a' but is never
    expect(filtered.value).toHaveLength(1)
    expect(filtered.value[0].id).toBe('alice')
  })

  it('setQuery calls router.replace', () => {
    const { setQuery } = usePeerFilter(peers, statsByKey, now)
    setQuery({ q: 'test' })
    expect(mockReplace).toHaveBeenCalledWith({ query: { q: 'test' } })
  })

  it('exposes current filter values from route', () => {
    routeQuery = { q: 'foo', sort: 'rx' as SortKey, status: 'online' as StatusFilter }
    const { q, sort, status } = usePeerFilter(peers, statsByKey, now)
    expect(q.value).toBe('foo')
    expect(sort.value).toBe('rx')
    expect(status.value).toBe('online')
  })
})
