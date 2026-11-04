import { shallowRef, watch, type Ref } from 'vue'
import type { ConnectionsResponse } from '../types/api'
import { deriveRates, type Rate, type RateSample } from '../utils/rates'

/**
 * Rates per connection id, recomputed on every /connections frame. Runs
 * whether or not the view is paused, so resuming shows current numbers.
 * A null frame (server switch, reconnect) starts a fresh sample.
 */
export function useConnectionRates(frame: Ref<ConnectionsResponse | null>, clock: () => number = () => performance.now()) {
  const rates = shallowRef<Map<string, Rate>>(new Map())
  let sample: RateSample | null = null

  watch(
    frame,
    (f) => {
      if (!f) {
        sample = null
        rates.value = new Map()
        return
      }
      const result = deriveRates(sample, f.connections, clock())
      sample = result.sample
      rates.value = result.rates
    },
    { immediate: true },
  )

  return rates
}
