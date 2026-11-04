<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { LogEntry, LogLevel } from '../types/api'
import { useApi } from '../composables/useApi'
import { useLogTail } from '../composables/useLogTail'
import { useNow } from '../composables/useNow'
import { LOG_HISTORY } from '../composables/streams'
import { QUIET_AFTER_MS, belowProcessLevel, isLogLevel, matchesLog, rustLogLevel, type StreamLevel } from '../utils/logs'
import { getAppMode } from '../lib/app-mode'
import LogsToolbar from '../components/logs/LogsToolbar.vue'
import LogList from '../components/logs/LogList.vue'

const route = useRoute()
const router = useRouter()
const { fetchConfigs } = useApi()
const hub = getAppMode() === 'hub'

// Level and search live in the URL, so a filtered tail can be linked to.
const first = (v: unknown) => (Array.isArray(v) ? v[0] : v)
const level = computed<StreamLevel>(() => {
  const l = first(route.query.level)
  return isLogLevel(l) ? l : 'info'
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

const { entries, status, error } = useLogTail(level)

// Pause freezes what's shown; lines keep arriving (and the buffer keeps
// trimming) underneath. Clear hides everything up to the newest line now.
const paused = shallowRef(false)
const frozen = shallowRef<readonly LogEntry[]>([])
const clearedSeq = shallowRef(0)
const wrap = shallowRef(false)

function togglePause() {
  if (paused.value) {
    paused.value = false
  } else {
    frozen.value = entries.value
    paused.value = true
  }
}

function clear() {
  clearedSeq.value = entries.value.at(-1)?.seq ?? clearedSeq.value
  if (paused.value) frozen.value = []
}

const pending = computed(() => {
  if (!paused.value) return 0
  const last = frozen.value.at(-1)?.seq ?? clearedSeq.value
  return entries.value.filter((e) => e.seq > last).length
})

const buffer = computed(() => (paused.value ? frozen.value : entries.value).filter((e) => e.seq > clearedSeq.value))
const needle = computed(() => q.value.trim().toLowerCase())
const shown = computed(() => (needle.value ? buffer.value.filter((e) => matchesLog(e, needle.value)) : buffer.value))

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
    if (s !== 'open') return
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
  if (status.value === 'connecting' || status.value === 'idle') return 'Connecting to the log stream…'
  if (status.value === 'reconnecting') return 'Reconnecting to the log stream…'
  return `Listening for ${level.value} lines and above.`
})
</script>

<template>
  <div class="logs-view">
    <header class="page-header">
      <h1 class="page-title">Logs</h1>
      <p class="page-subtitle">Live from shoes, {{ level }} and above. The panel keeps the last {{ LOG_HISTORY }} lines.</p>
    </header>

    <div v-if="status === 'error' && error" class="error-banner">{{ error }}</div>

    <LogsToolbar
      :level="level"
      :q="q"
      :paused="paused"
      :wrap="wrap"
      :pending="pending"
      :empty="buffer.length === 0"
      @level="setQuery({ level: $event })"
      @q="setQuery({ q: $event })"
      @toggle-pause="togglePause"
      @toggle-wrap="wrap = !wrap"
      @clear="clear"
    />

    <p v-if="filteredByProcess" class="note">
      shoes' default log level is <code>{{ defaultLevelText }}</code>, so {{ level }} lines only arrive from targets <code>RUST_LOG</code> raises on their own (like <code>shoes={{ rustLog }}</code>).
      <template v-if="hub">To raise every target, set <code>RUST_LOG={{ rustLog }}</code> in shoes-admin's environment and restart it; shoes inherits it.</template>
      <template v-else>To raise every target, start shoes with <code>RUST_LOG={{ rustLog }}</code>.</template>
    </p>
    <p v-else-if="level === 'debug' || level === 'trace'" class="note">
      {{ level === 'trace' ? 'Trace' : 'Debug' }} is chatty: on a busy server the {{ LOG_HISTORY }}-line buffer covers seconds, and shoes drops lines a slow subscriber can't keep up with.
    </p>

    <div class="card">
      <LogList v-if="shown.length" :entries="shown" :wrap="wrap" />
      <div v-else class="empty" role="status">
        <template v-if="buffer.length && needle">No lines in the buffer match “{{ q }}”.</template>
        <template v-else-if="quiet && !buffer.length">
          <strong>No log lines in the last {{ QUIET_AFTER_MS / 1000 }} s.</strong>
          shoes only streams what it logs<template v-if="processLevel">, and its default log level is <code>{{ defaultLevelText }}</code></template>.
          <template v-if="hub">Set <code>RUST_LOG=info</code> in shoes-admin's environment (<code>systemctl edit shoes-admin</code>, or <code>environment:</code> in the compose file) and restart it; shoes inherits it.</template>
          <template v-else>Start shoes with <code>RUST_LOG=info</code> for connections and warnings.</template>
        </template>
        <template v-else-if="buffer.length === 0 && clearedSeq && status === 'open'">Cleared. New lines appear here as shoes writes them.</template>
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
