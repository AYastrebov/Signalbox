export type RuntimeConfig = {
  apiUrl?: string
  authMode?: 'none' | 'passphrase'
  basePath?: string
  mode?: 'hub' | 'direct'
}

let cached: RuntimeConfig | null = null

export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  if (cached) return cached

  // In dev/mock mode, skip the fetch and use build-time env vars
  if (import.meta.env.DEV || import.meta.env.VITE_MOCK === 'true') {
    cached = {}
    return cached
  }

  let result: RuntimeConfig = {}
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}config.json`, { cache: 'no-store' })
    result = res.ok ? await res.json() : {}
  } catch {
    result = {}
  }
  cached = result
  return result
}

export function getRuntimeConfig(): RuntimeConfig {
  return cached ?? {}
}

export function getRuntimeApiUrl(): string | undefined {
  const runtime = getRuntimeConfig().apiUrl
  if (runtime) return runtime
  const env = import.meta.env.VITE_API_URL
  return env || undefined
}

export function getRuntimeAuthMode(): 'none' | 'passphrase' | undefined {
  const runtime = getRuntimeConfig().authMode
  if (runtime === 'none' || runtime === 'passphrase') return runtime
  const env = import.meta.env.VITE_AUTH_MODE
  if (env === 'none' || env === 'passphrase') return env
  return undefined
}
