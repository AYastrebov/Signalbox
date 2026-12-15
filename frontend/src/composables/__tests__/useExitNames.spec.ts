import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, reactive, shallowRef } from 'vue'
import { flushPromises } from '@vue/test-utils'
import type { Proxy } from '../../types/api'
import type { StreamStatus } from '../useStream'

const store = reactive({ activeServerId: 'a', activeServer: { url: 'http://a' } as { url: string } | null })
vi.mock('../../stores/server', () => ({ useServerStore: () => store }))
const api = vi.hoisted(() => ({ fetchProxies: vi.fn<() => Promise<Record<string, Proxy>>>() }))
vi.mock('../useApi', () => ({ useApi: () => api }))

import { useExitNames } from '../useExitNames'

const proxies = (relay: string) =>
  ({
    proxy: { name: 'proxy', type: 'Selector', all: [relay], now: relay, udp: true, alive: true, history: [] },
    [relay]: { name: relay, type: 'Relay', all: ['a', 'b'], udp: true, alive: true, history: [] },
  }) as unknown as Record<string, Proxy>

function setup() {
  const generation = shallowRef<number | null>(null)
  const status = shallowRef<StreamStatus>('connecting')
  const scope = effectScope()
  const out = scope.run(() => useExitNames(generation, status))!
  return { generation, status, scope, ...out }
}

beforeEach(() => {
  store.activeServerId = 'a'
  store.activeServer = { url: 'http://a' }
  api.fetchProxies.mockReset()
})

describe('useExitNames', () => {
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

  it("knows listeners' default routes, and keeps a name the config dropped until the server changes", async () => {
    const leaves = (names: Record<string, string>) =>
      Object.fromEntries(Object.entries(names).map(([name, type]) => [name, { name, type, udp: true, alive: true, history: [] }])) as unknown as Record<string, Proxy>
    api.fetchProxies.mockResolvedValueOnce(leaves({ DIRECT: 'Direct', 'client-5-1': 'Direct', 'client-6-1': 'Direct' }))
    const s = setup()
    await flushPromises()
    expect([...s.defaults.value]).toEqual(['client-5-1', 'client-6-1'])

    // client-5-1 is now somebody's VLESS client, and client-6-1 is gone.
    api.fetchProxies.mockResolvedValueOnce(leaves({ DIRECT: 'Direct', 'client-4-1': 'Direct', 'client-5-1': 'VLESS' }))
    s.generation.value = 2
    await flushPromises()
    expect([...s.defaults.value].sort()).toEqual(['client-4-1', 'client-6-1'])

    store.activeServerId = 'b'
    await nextTick()
    expect(s.defaults.value.size).toBe(0)
    s.scope.stop()
  })
})
