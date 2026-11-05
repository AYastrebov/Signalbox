import { getRuntimeConfig } from './runtime-config'

export type AppMode = 'hub' | 'direct'

/**
 * 'hub' when served by the sidecar (config.json says so). Mock builds are
 * direct, except `VITE_MOCK=true VITE_MOCK_HUB=true`, which fakes the hub.
 */
export function getAppMode(): AppMode {
  if (import.meta.env.VITE_MOCK === 'true') return import.meta.env.VITE_MOCK_HUB === 'true' ? 'hub' : 'direct'
  return getRuntimeConfig().mode === 'hub' ? 'hub' : 'direct'
}

/** Path the app is mounted under, from <base href>, always with a trailing slash. */
export function appBasePath(): string {
  const path = new URL(document.baseURI).pathname
  return path.endsWith('/') ? path : `${path}/`
}

export function hubApiBase(): string {
  return `${location.origin}${appBasePath()}api/v1`
}
