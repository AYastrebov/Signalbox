import { watch, type Ref } from 'vue'
import { hubUnreachable } from '../lib/hub-health'

/**
 * Hub mode: a page that failed to load while the hub didn't answer loads once it does. One that
 * has loaded is left alone, as a fresh copy could move an edit's revision from under it.
 */
export function useHubReturn(error: Ref<unknown>, load: () => unknown): void {
  watch(hubUnreachable, (away) => {
    if (!away && error.value) void load()
  })
}
