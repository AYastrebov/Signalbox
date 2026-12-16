import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, reactive, shallowRef } from 'vue'
import { flushPromises } from '@vue/test-utils'
import type { Proxy } from '../../types/api'
import type { StreamStatus } from '../useStream'

const store = reactive({ activeServerId: 'a', activeServer: { url: 'http://a' } as { url: string } | null })
vi.mock('../../stores/server', () => ({ useServerStore: () => store }))
const api = vi.hoisted(() => ({ fetchProxies: vi.fn<() => Promise<Record<string, Proxy>>>() }))
vi.mock('../useApi', () => ({ useApi: () => api }))
const session = vi.hoisted(() => ({ features: [] as string[] }))
vi.mock('../../stores/session', () => ({ useSessionStore: () => session }))
const hub = vi.hoisted(() => ({ hubFetch: vi.fn<(path: string) => Promise<Response>>() }))
vi.mock('../../lib/hub-api', () => hub)

import { useExitNames } from '../useExitNames'
import { conn } from '../../utils/__tests__/fixtures'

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
  session.features = []
  hub.hubFetch.mockReset()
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

  const leaves = (names: Record<string, string>) =>
    Object.fromEntries(Object.entries(names).map(([name, type]) => [name, { name, type, udp: true, alive: true, history: [] }])) as unknown as Record<string, Proxy>
  const exit = (name: string, ...all: string[]) => ({ [name]: { name, type: 'LoadBalance', all, udp: true, alive: true, history: [] } }) as unknown as Record<string, Proxy>

  it("knows listeners' default routes, and keeps a name the config dropped until the server changes", async () => {
    api.fetchProxies.mockResolvedValueOnce(leaves({ DIRECT: 'Direct', 'client-5-1': 'Direct', 'client-6-1': 'Direct' }))
    const s = setup()
    await flushPromises()
    const direct = (name: string) => s.shown([conn({ chains: [name] })])[0].chains[0] === 'DIRECT' && s.nameOf(name) === 'DIRECT'
    expect(['client-4-1', 'client-5-1', 'client-6-1'].filter(direct)).toEqual(['client-5-1', 'client-6-1'])

    // client-5-1 is now somebody's VLESS client, and client-6-1 is gone.
    api.fetchProxies.mockResolvedValueOnce(leaves({ DIRECT: 'Direct', 'client-4-1': 'Direct', 'client-5-1': 'VLESS' }))
    s.generation.value = 2
    await flushPromises()
    expect(['client-4-1', 'client-5-1', 'client-6-1'].filter(direct)).toEqual(['client-4-1', 'client-6-1'])

    store.activeServerId = 'b'
    await nextTick()
    expect(['client-4-1', 'client-5-1', 'client-6-1'].filter(direct)).toEqual([])
    s.scope.stop()
  })

  describe('a server nobody named', () => {
    const config = (...addresses: string[]) =>
      new Response(JSON.stringify({ live: 1, rows: [{ source: 'panel', id: 1, index: 0, enabled: true, kind: 'client_group', entry: { client_group: 'auto', client_chains: addresses.map((address) => ({ chain: [{ address, protocol: { type: 'socks' } }] })) } }] }))
    const running = { ...leaves({ DIRECT: 'Direct', 'client-1-1': 'Socks5', 'client-1-2': 'Socks5' }), ...exit('auto', 'client-1-1', 'client-1-2') }
    const through = (s: ReturnType<typeof setup>, shoesGeneration: number) => s.shown([conn({ chains: ['client-1-1', 'auto'], shoesGeneration })])[0].chains

    it('goes by its address, and a connection from before a reload by the one it had then', async () => {
      session.features = ['forms-exits']
      api.fetchProxies.mockResolvedValue(running)
      hub.hubFetch.mockResolvedValueOnce(config('nl.example:1080', 'de.example:1080'))
      const s = setup()
      s.generation.value = 3
      await vi.waitFor(() => expect(through(s, 3)).toEqual(['nl.example', 'auto']))
      expect(s.nameOf('client-1-2')).toBe('de.example')

      // Its number is another server's now.
      hub.hubFetch.mockResolvedValueOnce(config('se.example:1080', 'nl.example:1080'))
      s.generation.value = 4
      await vi.waitFor(() => expect(through(s, 4)).toEqual(['se.example', 'auto']))
      expect(through(s, 3)).toEqual(['nl.example', 'auto'])
      expect(through(s, 2)).toEqual(['client-1-1', 'auto'])
      s.scope.stop()
    })

    it("keeps the controller's name when the hub has no answer", async () => {
      session.features = ['forms-exits']
      api.fetchProxies.mockResolvedValue(running)
      hub.hubFetch.mockRejectedValue(new Error('offline'))
      const s = setup()
      s.generation.value = 1
      await vi.waitFor(() => expect(hub.hubFetch).toHaveBeenCalled())
      await flushPromises()
      expect(through(s, 1)).toEqual(['client-1-1', 'auto'])
      s.scope.stop()
    })

    it('is all the config is read for: not in direct mode, nor when every server has a name', async () => {
      api.fetchProxies.mockResolvedValue(running)
      const s = setup()
      s.generation.value = 1
      await flushPromises()
      session.features = ['forms-exits']
      // One default route, and one server that goes by its exit.
      api.fetchProxies.mockResolvedValue({ ...leaves({ DIRECT: 'Direct', 'client-5-1': 'Direct', 'client-1-1': 'Socks5' }), ...exit('nl', 'client-1-1') })
      s.generation.value = 2
      await flushPromises()
      expect(hub.hubFetch).not.toHaveBeenCalled()
      expect(s.nameOf('client-1-1')).toBe('nl')
      s.scope.stop()
    })
  })
})
