import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, reactive, shallowRef } from 'vue'
import { flushPromises } from '@vue/test-utils'
import type { Proxy } from '../../types/api'
import type { StreamStatus } from '../useStream'

const store = reactive({ activeServerId: 'a', activeServer: { url: 'http://a' } as { url: string } | null })
vi.mock('../../stores/server', () => ({ useServerStore: () => store }))
const api = vi.hoisted(() => ({ fetchProxies: vi.fn<() => Promise<Record<string, Proxy>>>() }))
vi.mock('../useApi', () => ({ useApi: () => api }))

import { useRelays } from '../useRelays'

const proxies = (relay: string) =>
  ({
    proxy: { name: 'proxy', type: 'Selector', all: [relay], now: relay, udp: true, alive: true, history: [] },
    [relay]: { name: relay, type: 'Relay', all: ['a', 'b'], udp: true, alive: true, history: [] },
  }) as unknown as Record<string, Proxy>

function setup() {
  const generation = shallowRef<number | null>(null)
  const status = shallowRef<StreamStatus>('connecting')
  const scope = effectScope()
  const out = scope.run(() => useRelays(generation, status))!
  return { generation, status, scope, ...out }
}

beforeEach(() => {
  store.activeServerId = 'a'
  store.activeServer = { url: 'http://a' }
  api.fetchProxies.mockReset()
})

describe('useRelays', () => {
  it('loads the Relay nodes on mount and again on a new generation or a reopened stream', async () => {
    api.fetchProxies.mockResolvedValueOnce(proxies('via-a'))
    const s = setup()
    await flushPromises()
    expect(s.relays.value).toEqual([{ name: 'via-a', hops: ['a', 'b'], groups: ['proxy'] }])
    api.fetchProxies.mockResolvedValueOnce(proxies('via-b'))
    s.generation.value = 1
    await flushPromises()
    expect(s.relays.value.map((r) => r.name)).toEqual(['via-b'])
    api.fetchProxies.mockResolvedValueOnce(proxies('via-c'))
    s.status.value = 'open'
    await flushPromises()
    expect(s.relays.value.map((r) => r.name)).toEqual(['via-c'])
    s.scope.stop()
  })

  it('a failure leaves no relays, and a server switch clears them and drops a late answer', async () => {
    api.fetchProxies.mockRejectedValueOnce(new Error('offline'))
    const s = setup()
    await flushPromises()
    expect(s.relays.value).toEqual([])

    let answer!: (p: Record<string, Proxy>) => void
    api.fetchProxies.mockReturnValueOnce(new Promise((r) => (answer = r)))
    s.generation.value = 1
    await nextTick()
    store.activeServerId = 'b'
    await nextTick()
    answer(proxies('old'))
    await flushPromises()
    expect(s.relays.value).toEqual([])
    s.scope.stop()
  })
})
