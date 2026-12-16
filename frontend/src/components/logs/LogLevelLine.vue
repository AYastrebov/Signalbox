<script setup lang="ts">
// What shoes writes, and the switch for it (spec 36): the buttons above only filter that. The hub
// changes it in the running shoes, so no connection drops.
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { hubFetch } from '../../lib/hub-api'
import type { LogLevel, LogLevelSetting } from '../../types/hub'

/** The log stream is open. It closes with shoes, and the next one may write something else. */
const props = defineProps<{ live: boolean }>()

const { t, te } = useI18n()
const setting = shallowRef<LogLevelSetting | null>(null)
const busy = shallowRef(false)
const error = shallowRef<string | null>(null)
let asked = 0

async function request(init?: RequestInit) {
  const mine = ++asked
  const res = await hubFetch('/settings/log-level', init)
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new Error(body?.message ?? `HTTP ${res.status}`)
  // The last call wins: a read that a change overtook says what was before it.
  if (mine === asked) setting.value = body
}

watch(
  () => props.live,
  async () => {
    if (busy.value) return
    // Without an answer the line keeps what it said, or stays away.
    await request().catch(() => {})
  },
  { immediate: true },
)

const writes = computed(() => {
  const level = setting.value?.level ?? ''
  return te(`logs.level.writes.${level}`) ? t(`logs.level.writes.${level}`) : t('logs.level.writes.other', { level })
})
const pending = computed(() => (setting.value?.pending ? t(`logs.level.pending.${setting.value.pending}`) : ''))
/** What the button asks for: the other of the two, from what is chosen. */
const next = computed<LogLevel>(() => (['info', 'debug', 'trace'].includes(setting.value?.pending ?? setting.value?.level ?? '') ? 'error' : 'info'))

async function change() {
  if (busy.value) return
  busy.value = true
  error.value = null
  try {
    await request({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ level: next.value }) })
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div v-if="setting" class="level-line" data-test="log-level">
    <p class="level-text" role="status">{{ pending ? `${writes} ${pending}` : writes }}</p>
    <!-- Not disabled while it waits: that would drop its focus. -->
    <button type="button" class="ui-btn" :aria-disabled="busy" data-test="log-level-change" @click="change">{{ t(`logs.level.to.${next}`) }}</button>
    <p v-if="error" class="level-error" role="alert" data-test="log-level-error">{{ t('logs.level.failed', { message: error }) }}</p>
  </div>
</template>

<style scoped>
.level-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  margin-bottom: 12px;
}

.level-text,
.level-error {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.level-error {
  flex-basis: 100%;
  color: var(--danger);
}
</style>
