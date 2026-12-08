import { onScopeDispose, readonly, shallowRef, watch } from 'vue'
import { usageSpan, type UsageRange } from '../components/users/usage-range'
import { hubFetch } from '../lib/hub-api'
import { expectJson } from '../lib/hub-apply'
import type { Usage } from '../types/hub'

export interface UsageAsk {
  range: UsageRange
  /** One user's alone. */
  user?: string
}

/** The hub reads shoes' counts every 10 s. */
const POLL_MS = 30_000

/**
 * What users moved (spec 31, stage 2), for the period `ask` names, kept up to date while the
 * component is there; nothing is asked while it is null.
 */
export function useHubUsage(ask: () => UsageAsk | null) {
  const usage = shallowRef<(Usage & { range: UsageRange }) | null>(null)
  const error = shallowRef<string | null>(null)

  let seq = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function stop() {
    seq++
    clearTimeout(timer)
  }
  async function load({ range, user }: UsageAsk): Promise<void> {
    stop()
    const mine = seq
    const { from, step, points } = usageSpan(range, Date.now())
    try {
      const of = user ? `&user=${encodeURIComponent(user)}` : ''
      const next = await expectJson<Usage>(await hubFetch(`/usage?from=${from}&step=${step}&points=${points}${of}`))
      if (mine !== seq) return
      usage.value = { ...next, range }
      error.value = null
    } catch (e) {
      if (mine !== seq) return
      error.value = e instanceof Error ? e.message : String(e)
    }
    timer = setTimeout(() => load({ range, user }), POLL_MS)
  }
  watch(
    () => {
      const a = ask()
      return a && ([a.range, a.user] as const)
    },
    (now, before) => {
      if (now?.join() === before?.join() && now) return
      // Another user's numbers must not stand in for this one's.
      if (!now || now[1] !== before?.[1]) usage.value = null
      error.value = null
      stop()
      if (now) void load({ range: now[0], user: now[1] })
    },
    { immediate: true },
  )
  onScopeDispose(stop)

  return { usage: readonly(usage) as typeof usage, error: readonly(error) }
}
