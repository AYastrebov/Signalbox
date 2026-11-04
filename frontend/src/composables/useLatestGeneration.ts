import { shallowRef, watch, type Ref } from 'vue'
import type { ConnectionsResponse } from '../types/api'

/**
 * The newest `shoesGeneration` seen on this stream session. It only goes up:
 * when the last connection from after a reload closes, the remaining older
 * ones are still pre-reload. A null frame (server switch, reconnect) starts over.
 */
export function useLatestGeneration(frame: Ref<ConnectionsResponse | null>) {
  const latest = shallowRef<number | null>(null)
  watch(
    frame,
    (f) => {
      if (!f) {
        latest.value = null
        return
      }
      let max = latest.value ?? 0
      for (const c of f.connections) if (c.shoesGeneration > max) max = c.shoesGeneration
      if (f.connections.length > 0 || latest.value !== null) latest.value = max
    },
    { immediate: true },
  )
  return latest
}
