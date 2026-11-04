import { describe, expect, it } from 'vitest'
import { nextTick, shallowRef } from 'vue'
import { useLatestGeneration } from '../useLatestGeneration'
import type { ConnectionsResponse } from '../../types/api'
import { conn } from '../../utils/__tests__/fixtures'

const frame = (...gens: number[]): ConnectionsResponse => ({
  downloadTotal: 0,
  uploadTotal: 0,
  memory: 0,
  connections: gens.map((g) => conn({ shoesGeneration: g })),
})

describe('useLatestGeneration', () => {
  it('keeps the highest generation seen until the stream resets', async () => {
    const f = shallowRef<ConnectionsResponse | null>(null)
    const latest = useLatestGeneration(f)
    expect(latest.value).toBeNull()
    f.value = frame(1, 2)
    await nextTick()
    expect(latest.value).toBe(2)
    // The last generation-2 connection closed; generation 1 is still pre-reload.
    f.value = frame(1)
    await nextTick()
    expect(latest.value).toBe(2)
    f.value = null
    await nextTick()
    expect(latest.value).toBeNull()
    f.value = frame(1)
    await nextTick()
    expect(latest.value).toBe(1)
  })
})
