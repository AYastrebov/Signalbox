import { computed, effectScope, onScopeDispose, shallowRef, watch, type EffectScope, type Ref } from 'vue'
import type { LogEntry } from '../types/api'
import type { StreamLevel } from '../utils/logs'
import type { StreamStatus } from './useStream'
import { useLogs } from './streams'

type Tail = ReturnType<typeof useLogs>

/**
 * `useLogs` for a level that changes. Each level is its own channel (shoes
 * filters server-side and sends no backlog), so a new level means a new
 * subscription and an empty buffer; the old one is released.
 */
export function useLogTail(level: Ref<StreamLevel>) {
  const tail = shallowRef<Tail | null>(null)
  let scope: EffectScope | null = null

  watch(
    level,
    (l) => {
      scope?.stop()
      scope = effectScope()
      tail.value = scope.run(() => useLogs(l)) ?? null
    },
    { immediate: true },
  )
  onScopeDispose(() => scope?.stop())

  return {
    entries: computed<LogEntry[]>(() => tail.value?.state.value ?? []),
    status: computed<StreamStatus>(() => tail.value?.status.value ?? 'idle'),
    error: computed<string | null>(() => tail.value?.error.value ?? null),
  }
}
