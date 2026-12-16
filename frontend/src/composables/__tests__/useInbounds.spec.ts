import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, reactive, shallowRef } from 'vue'
import { flushPromises } from '@vue/test-utils'
import type { Rule } from '../../types/api'
import type { StreamStatus } from '../useStream'

const store = reactive({ activeServerId: 'a', activeServer: { url: 'http://a' } as { url: string } | null })
vi.mock('../../stores/server', () => ({ useServerStore: () => store }))
const api = vi.hoisted(() => ({ fetchRules: vi.fn<() => Promise<Rule[]>>() }))
vi.mock('../useApi', () => ({ useApi: () => api }))

import { useInbounds } from '../useInbounds'

const rules = (...inbounds: string[]): Rule[] =>
  inbounds.map((inbound, index) => ({ index, type: 'Shoes', payload: '', proxy: 'DIRECT', size: -1, shoes: { inbound, scope: 'root' } }))

function setup() {
  const generation = shallowRef<number | null>(null)
  const status = shallowRef<StreamStatus>('connecting')
  const scope = effectScope()
  const out = scope.run(() => useInbounds(generation, status))!
  return { generation, status, scope, ...out }
}

beforeEach(() => {
  store.activeServerId = 'a'
  store.activeServer = { url: 'http://a' }
  api.fetchRules.mockReset()
})

describe('useInbounds', () => {
  it('loads on mount, dedupes, and reloads on a new generation', async () => {
    api.fetchRules.mockResolvedValueOnce(rules('reality', 'reality', 'hy2'))
    const s = setup()
    await flushPromises()
    expect(s.inbounds.value).toEqual(['reality', 'hy2'])
    api.fetchRules.mockResolvedValueOnce(rules('reality', 'hy2'))
    s.generation.value = 1
    await flushPromises()
    expect(api.fetchRules).toHaveBeenCalledTimes(2)
    api.fetchRules.mockResolvedValueOnce(rules('reality'))
    s.generation.value = 2
    await flushPromises()
    expect(s.inbounds.value).toEqual(['reality'])
    s.scope.stop()
  })

  it('says it has an answer only once it has one', async () => {
    api.fetchRules.mockRejectedValueOnce(new Error('offline'))
    const s = setup()
    await flushPromises()
    expect(s.loaded.value).toBe(false)
    api.fetchRules.mockResolvedValueOnce([])
    s.generation.value = 1
    await flushPromises()
    expect(s.loaded.value).toBe(true)
    store.activeServerId = 'b'
    await nextTick()
    expect(s.loaded.value).toBe(false)
    s.scope.stop()
  })

  it('clears on a server switch and reloads when the stream opens, even with no traffic', async () => {
    api.fetchRules.mockResolvedValueOnce(rules('old-listener'))
    const s = setup()
    await flushPromises()
    s.status.value = 'open'
    api.fetchRules.mockResolvedValueOnce(rules('old-listener'))
    await flushPromises()

    store.activeServerId = 'b'
    store.activeServer = { url: 'http://b' }
    await nextTick()
    expect(s.inbounds.value).toEqual([])

    s.status.value = 'connecting'
    await nextTick()
    api.fetchRules.mockResolvedValueOnce(rules('new-listener'))
    s.status.value = 'open'
    await flushPromises()
    expect(s.inbounds.value).toEqual(['new-listener'])
    s.scope.stop()
  })

  it('refreshes on the first generation: a reload before any traffic is picked up', async () => {
    api.fetchRules.mockResolvedValueOnce(rules('reality', 'removed-listener'))
    const s = setup()
    s.status.value = 'open'
    api.fetchRules.mockResolvedValueOnce(rules('reality', 'removed-listener'))
    await flushPromises()
    expect(s.inbounds.value).toContain('removed-listener')
    // shoes reloaded while idle; the first connection carries generation 2.
    api.fetchRules.mockResolvedValueOnce(rules('reality', 'added-listener'))
    s.generation.value = 2
    await flushPromises()
    expect(s.inbounds.value).toEqual(['reality', 'added-listener'])
    s.scope.stop()
  })

  it('drops an answer from the previous server', async () => {
    let release!: (r: Rule[]) => void
    api.fetchRules.mockImplementationOnce(() => new Promise((r) => (release = r)))
    const s = setup()
    store.activeServerId = 'b'
    await nextTick()
    release(rules('from-old-server'))
    await flushPromises()
    expect(s.inbounds.value).toEqual([])
    s.scope.stop()
  })

  it('recovers from a failed first load when the stream opens', async () => {
    api.fetchRules.mockRejectedValueOnce(new Error('HTTP 502'))
    const s = setup()
    await flushPromises()
    expect(s.error.value).toBe('HTTP 502')
    api.fetchRules.mockResolvedValueOnce(rules('reality'))
    s.status.value = 'open'
    await flushPromises()
    expect(s.error.value).toBeNull()
    expect(s.inbounds.value).toEqual(['reality'])
    s.scope.stop()
  })
})
