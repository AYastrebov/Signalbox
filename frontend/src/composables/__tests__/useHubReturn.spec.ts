import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, shallowRef } from 'vue'
import { useHubReturn } from '../useHubReturn'
import { forgetHubHealth, noteHubHealth, noteHubUnreachable } from '../../lib/hub-health'

beforeEach(() => forgetHubHealth())

describe('useHubReturn', () => {
  it('loads what failed once the hub answers, and leaves alone what loaded', async () => {
    const error = shallowRef<string | null>('no')
    const load = vi.fn(() => (error.value = null))
    const scope = effectScope()
    scope.run(() => useHubReturn(error, load))
    for (const times of [1, 1]) {
      noteHubUnreachable()
      await nextTick()
      noteHubHealth({})
      await nextTick()
      expect(load).toHaveBeenCalledTimes(times)
    }
    scope.stop()
  })
})
