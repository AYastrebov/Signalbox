import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import type { LogEntry } from '../types/api'
import type { RecentLine, RecentLogs } from '../types/hub'
import { hubFetch } from '../lib/hub-api'
import { findRecent, recentEntries, type StreamLevel } from '../utils/logs'
import { LOG_HISTORY } from './streams'
import type { StreamStatus } from './useStream'

/** How often to ask for what shoes writes while its own stream is away. */
export const RECENT_POLL_MS = 5_000

interface Options {
  /** The hub keeps the last lines (its `recent-logs` feature). Without it, only `live` shows. */
  enabled: Ref<boolean>
  level: Ref<StreamLevel>
  live: Ref<LogEntry[]>
  status: Ref<StreamStatus>
  /** The newest line when the list was cleared: it and those before it stay away. */
  cleared: Ref<LogEntry | null>
}

/**
 * What shoes wrote before its log stream opened, from the hub, with the live lines after it
 * (spec 36). shoes streams no backlog, and a stream that opens again starts empty, so the hub's
 * lines are read each time it opens. While it is away (shoes is down, say) they are read on a
 * timer, and show on their own: they hold what the stream sent and all that came after.
 */
export function useRecentLogs({ enabled, level, live, status, cleared }: Options) {
  const recent = shallowRef<{ lines: readonly RecentLine[]; open: boolean } | null>(null)
  const open = computed(() => status.value === 'open')
  let asked = 0

  async function read() {
    const mine = ++asked
    const wasOpen = open.value
    try {
      const res = await hubFetch('/logs/recent')
      if (!res.ok) return
      const { lines } = (await res.json()) as RecentLogs
      if (mine === asked) recent.value = { lines, open: wasOpen }
    } catch {
      // The live lines are there without them, and the next opening asks again.
    }
  }

  let timer: ReturnType<typeof setInterval> | null = null
  function stop() {
    if (timer !== null) clearInterval(timer)
    timer = null
  }
  watch(
    [enabled, open, level],
    ([on, isOpen]) => {
      stop()
      if (!on) return
      void read()
      if (!isOpen) timer = setInterval(() => document.visibilityState === 'visible' && void read(), RECENT_POLL_MS)
    },
    { immediate: true },
  )
  onScopeDispose(stop)

  // In steps, so a live line only costs the last one: a busy stream brings many a second.
  const kept = computed<LogEntry[]>(() => {
    const all = recentEntries(recent.value?.lines ?? [], level.value)
    if (!cleared.value) return all
    const at = findRecent(all, cleared.value)
    const time = Date.parse(cleared.value.time)
    return at >= 0 ? all.slice(at + 1) : all.filter((e) => Date.parse(e.time) > time)
  })
  const firstLive = computed(() => live.value[0])
  /** Without the lines the stream has too. */
  const before = computed(() => {
    const overlap = firstLive.value ? findRecent(kept.value, firstLive.value) : -1
    return overlap < 0 ? kept.value : kept.value.slice(0, overlap)
  })

  return computed<LogEntry[]>(() => {
    if (!enabled.value || !recent.value) return live.value
    if (!open.value && !recent.value.open) return kept.value
    return [...before.value, ...live.value].slice(-LOG_HISTORY)
  })
}
