<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import type { LogEntry, LogLevel } from '../types/api'
import { useApi } from '../composables/useApi'
import { useLogTail } from '../composables/useLogTail'
import { useRecentLogs } from '../composables/useRecentLogs'
import { useNow } from '../composables/useNow'
import { useSessionStore } from '../stores/session'
import { LOG_HISTORY } from '../composables/streams'
import { QUIET_AFTER_MS, belowProcessLevel, isClientClose, isLogLevel, matchesLog, rustLogLevel, LOG_LEVELS, RELEASED_LEVELS, type StreamLevel } from '../utils/logs'
import { getAppMode } from '../lib/app-mode'
import LogsToolbar from '../components/logs/LogsToolbar.vue'
import LogLevelLine from '../components/logs/LogLevelLine.vue'
import LogList from '../components/logs/LogList.vue'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const { fetchConfigs } = useApi()
const hub = getAppMode() === 'hub'
/** This hub can change what shoes writes (spec 36), so the page has no need of `RUST_LOG`. */
const session = useSessionStore()
const switchable = computed(() => hub && session.features.includes('log-level'))
// The hub runs a released shoes, which has no messages of the others.
const levels = computed(() => (switchable.value ? RELEASED_LEVELS : LOG_LEVELS))

// Level and search live in the URL, so a filtered tail can be linked to.
const first = (v: unknown) => (Array.isArray(v) ? v[0] : v)
const level = computed<StreamLevel>(() => {
  const l = first(route.query.level)
  return isLogLevel(l) && levels.value.includes(l) ? l : 'info'
})
const q = computed(() => {
  const v = first(route.query.q)
  return typeof v === 'string' ? v : ''
})

function setQuery(patch: { level?: StreamLevel; q?: string }) {
  const next = { level: patch.level ?? level.value, q: patch.q ?? q.value }
  const query: Record<string, string> = {}
  if (next.level !== 'info') query.level = next.level
  if (next.q) query.q = next.q
  void router.replace({ query })
}

const { entries: live, status, error } = useLogTail(level)
// The newest line when Clear was pressed: it hides that one and those before it.
const cleared = shallowRef<LogEntry | null>(null)
const entries = useRecentLogs({ enabled: computed(() => hub && session.features.includes('recent-logs')), level, live, status, cleared })

// Pause freezes what's shown; lines keep arriving (and the buffer keeps
// trimming) underneath.
const paused = shallowRef(false)
const frozen = shallowRef<readonly LogEntry[]>([])
const clearedSeq = shallowRef(0)
const wrap = shallowRef(false)
// Clients hanging up uncleanly, which shoes logs as errors (utils/logs.ts).
const hideClientCloses = shallowRef(false)

function togglePause() {
  if (paused.value) {
    paused.value = false
  } else {
    frozen.value = entries.value
    paused.value = true
  }
}

function clear() {
  const newest = entries.value.at(-1)
  if (!newest) return
  cleared.value = newest
  // A line from before the stream has no live one behind it to hide.
  if (newest.seq > 0) clearedSeq.value = newest.seq
  if (paused.value) frozen.value = []
}

const pending = computed(() => {
  if (!paused.value) return 0
  const last = frozen.value.at(-1)?.seq ?? clearedSeq.value
  return entries.value.filter((e) => e.seq > last).length
})

const buffer = computed(() => (paused.value ? frozen.value : entries.value).filter((e) => e.seq < 0 || e.seq > clearedSeq.value))
const needle = computed(() => q.value.trim().toLowerCase())
const shown = computed(() =>
  buffer.value.filter((e) => (!needle.value || matchesLog(e, needle.value)) && !(hideClientCloses.value && isClientClose(e))),
)

// A new level is a new stream with an empty buffer; a pause from the old
// level would show lines the new filter excludes.
watch(level, () => {
  paused.value = false
  frozen.value = []
})

// Quiet stream: open, and nothing has arrived for QUIET_AFTER_MS.
const now = useNow(1000)
const lastActivity = shallowRef(Date.now())
watch(status, (s) => {
  if (s === 'open') lastActivity.value = Date.now()
})
watch(
  () => entries.value.at(-1)?.seq,
  () => {
    lastActivity.value = Date.now()
  },
)
const quiet = computed(() => status.value === 'open' && now.value - lastActivity.value >= QUIET_AFTER_MS)

// shoes only streams what its own logger lets through (default `error`), and
// /configs reports that level. Re-read it whenever the stream (re)opens.
const processLevel = shallowRef<LogLevel | null>(null)
watch(
  status,
  async (s) => {
    if (s !== 'open' || switchable.value) return
    try {
      processLevel.value = (await fetchConfigs())['log-level']
    } catch {
      processLevel.value = null
    }
  },
  { immediate: true },
)
const filteredByProcess = computed(() => !!processLevel.value && belowProcessLevel(level.value, processLevel.value))
// `silent` is what shoes reports when RUST_LOG names targets only (`shoes=debug`).
const defaultLevelText = computed(() => (processLevel.value === 'silent' ? 'off' : processLevel.value))
const rustLog = computed(() => rustLogLevel(level.value))

const statusText = computed(() => {
  if (status.value === 'connecting' || status.value === 'idle') return t('logs.status.connecting')
  if (status.value === 'reconnecting') return t('logs.status.reconnecting')
  return t('logs.status.listening', { level: level.value })
})
</script>

<template>
  <div class="logs-view">
    <header class="page-header">
      <h1 class="page-title">{{ t('logs.title') }}</h1>
      <p class="page-subtitle">{{ t('logs.subtitle', { level, n: LOG_HISTORY }, LOG_HISTORY) }}</p>
    </header>

    <div v-if="status === 'error' && error" class="error-banner">{{ error }}</div>

    <LogsToolbar
      :levels="levels"
      :level="level"
      :q="q"
      :paused="paused"
      :wrap="wrap"
      :hide-client-closes="hideClientCloses"
      :pending="pending"
      :empty="buffer.length === 0"
      @level="setQuery({ level: $event })"
      @q="setQuery({ q: $event })"
      @toggle-pause="togglePause"
      @toggle-wrap="wrap = !wrap"
      @toggle-client-closes="hideClientCloses = !hideClientCloses"
      @clear="clear"
    />

    <LogLevelLine v-if="switchable" :live="status === 'open'" />
    <p v-else-if="filteredByProcess" class="note">
      <i18n-t keypath="logs.processNote" scope="global">
        <template #current><code>{{ defaultLevelText }}</code></template>
        <template #level>{{ level }}</template>
        <template #rustLog><code>RUST_LOG</code></template>
        <template #example><code>shoes={{ rustLog }}</code></template>
      </i18n-t>
      {{ ' ' }}
      <i18n-t :keypath="hub ? 'logs.processFixHub' : 'logs.processFixDirect'" scope="global">
        <template #env><code>RUST_LOG={{ rustLog }}</code></template>
      </i18n-t>
    </p>
    <p v-else-if="level === 'debug' || level === 'trace'" class="note">
      <i18n-t keypath="logs.chatty" scope="global">
        <template #level><code>{{ level }}</code></template>
        <template #n>{{ LOG_HISTORY }}</template>
      </i18n-t>
    </p>

    <div class="card">
      <LogList v-if="shown.length" :entries="shown" :wrap="wrap" />
      <div v-else class="empty" role="status">
        <template v-if="buffer.length && needle">{{ t('logs.noMatch', { q }) }}</template>
        <template v-else-if="buffer.length && hideClientCloses">{{ t('logs.onlyClientCloses') }}</template>
        <template v-else-if="quiet && !buffer.length">
          <strong>{{ t('logs.quiet.title', { n: QUIET_AFTER_MS / 1000 }) }}</strong>
          <i18n-t v-if="processLevel" keypath="logs.quiet.bodyLevel" scope="global">
            <template #current><code>{{ defaultLevelText }}</code></template>
          </i18n-t>
          <template v-else>{{ t('logs.quiet.body') }}</template>
          {{ ' ' }}
          <i18n-t v-if="hub && !switchable" keypath="logs.quiet.fixHub" scope="global">
            <template #env><code>RUST_LOG=info</code></template>
            <template #systemctl><code>systemctl edit shoes-admin</code></template>
            <template #compose><code>environment:</code></template>
          </i18n-t>
          <i18n-t v-else-if="!hub" keypath="logs.quiet.fixDirect" scope="global">
            <template #env><code>RUST_LOG=info</code></template>
          </i18n-t>
        </template>
        <template v-else-if="buffer.length === 0 && cleared && status === 'open'">{{ t('logs.cleared') }}</template>
        <template v-else>{{ statusText }}</template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.card {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-surface);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}

.note {
  margin-bottom: 12px;
  font-size: 0.8rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.empty {
  padding: 40px 24px;
  max-width: 64ch;
  margin: 0 auto;
  text-align: center;
  font-size: 0.85rem;
  line-height: 1.6;
  color: var(--text-secondary);
}

.empty strong {
  display: block;
  margin-bottom: 4px;
  color: var(--text-primary);
  font-weight: 600;
}

code {
  font-family: var(--font-mono);
  font-size: 0.92em;
  color: var(--text-primary);
}
</style>
