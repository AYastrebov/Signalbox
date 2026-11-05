import { inject } from 'vue'
import type { InjectionKey } from 'vue'
import type { useHubConfig } from './useHubConfig'

export type HubConfigApi = ReturnType<typeof useHubConfig>

/** The Config view's own `useHubConfig()` instance, provided to its panels (restore needs its ETag). */
export const hubConfigKey: InjectionKey<HubConfigApi> = Symbol('hubConfig')

/** The provided hub config client. Throws when no ancestor provides it. */
export function injectHubConfig(): HubConfigApi {
  const api = inject(hubConfigKey, null)
  if (!api) throw new Error('useHubConfig was not provided: wrap this component in a view that calls provide(hubConfigKey, useHubConfig()).')
  return api
}
