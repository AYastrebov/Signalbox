<script setup lang="ts">
// What one user moved (specs/31-users.md, stage 2): in a day, a week, a month or a year, over time
// and through each listener.
import { computed, shallowRef, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHubUsage } from '../../composables/useHubUsage'
import { useModal } from '../../composables/useModal'
import { useSettingsStore } from '../../stores/settings'
import type { Traffic, UserUsage } from '../../types/hub'
import { formatBytes } from '../../utils/format'
import UsageAmount from './UsageAmount.vue'
import UsageChart from './UsageChart.vue'
import { pointLabel, startLabel, USAGE_RANGES, type UsageRange } from './usage-range'

const props = defineProps<{ open: boolean; user: { id: string; name: string } | null }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const settings = useSettingsStore()

const uid = useId()
const dialog = shallowRef<HTMLDialogElement | null>(null)
const heading = shallowRef<HTMLElement | null>(null)
const range = shallowRef<UsageRange>('month')
const ranges = Object.keys(USAGE_RANGES) as UsageRange[]
const cursor = shallowRef<number | null>(null)

const { usage, error } = useHubUsage(() => (props.open && props.user ? { range: range.value, user: props.user.id } : null))
/** Nothing moved is no entry. */
const none = (points: number): Omit<UserUsage, 'id' | 'name'> => ({ total: { upload: 0, download: 0 }, points: Array.from({ length: points }, () => ({ upload: 0, download: 0 })), listeners: [] })
const of = computed(() => usage.value && (usage.value.users[0] ?? none(USAGE_RANGES[usage.value.range].points)))

const size = (n: number) => formatBytes(n, settings.byteUnits)
const spoken = (when: string, { upload, download }: Traffic) => t('users.usage.spoken', { when, down: size(download), up: size(upload) })
const peak = computed(() => Math.max(0, ...(of.value?.points ?? []).flatMap((p) => [p.upload, p.download])))
const chosen = computed(() => {
  const i = cursor.value
  const traffic = i === null ? undefined : of.value?.points[i]
  return i !== null && traffic && usage.value ? { when: pointLabel(usage.value.range, usage.value.from, i), traffic } : null
})
const valuetext = computed(() => {
  if (!usage.value || !of.value) return ''
  return chosen.value ? spoken(chosen.value.when, chosen.value.traffic) : spoken(t(`users.usage.range.${usage.value.range}`), of.value.total)
})

function choose(next: UsageRange) {
  range.value = next
  cursor.value = null
}

useModal(
  () => dialog.value,
  () => props.open,
  {
    reset: () => choose('month'),
    opened: () => heading.value?.focus(),
  },
)
</script>

<template>
  <dialog ref="dialog" class="usage-dialog" :aria-labelledby="`${uid}-title`" @cancel.prevent="emit('close')" @close="open && emit('close')">
    <div v-if="open" class="usage">
      <h2 :id="`${uid}-title`" ref="heading" class="usage-title" tabindex="-1">{{ t('users.usage.title', { name: user?.name ?? '' }) }}</h2>
      <div class="ranges" role="group" :aria-label="t('users.usage.period')">
        <button v-for="r in ranges" :key="r" type="button" class="ui-btn ui-btn--small" :aria-pressed="range === r" :data-test="`usage-${r}`" @click="choose(r)">{{ t(`users.usage.range.${r}`) }}</button>
      </div>

      <p v-if="error" class="usage-error" role="alert">{{ t('users.usage.loadError', { message: error }) }}</p>
      <template v-if="usage && of">
        <dl class="totals">
          <div>
            <dt><span class="swatch swatch--down" aria-hidden="true" />{{ t('users.usage.download') }}</dt>
            <dd data-test="usage-download">{{ size(of.total.download) }}</dd>
          </div>
          <div>
            <dt><span class="swatch swatch--up" aria-hidden="true" />{{ t('users.usage.upload') }}</dt>
            <dd data-test="usage-upload">{{ size(of.total.upload) }}</dd>
          </div>
        </dl>

        <div>
          <p class="scale" data-test="usage-readout">
            <template v-if="chosen"><span>{{ chosen.when }}</span> <UsageAmount :traffic="chosen.traffic" /></template>
            <span v-else-if="peak">{{ t('users.usage.peak', { size: size(peak) }) }}</span>
            <span v-else>{{ t('users.usage.nothing') }}</span>
          </p>
          <UsageChart :points="of.points" :cursor="cursor" :label="t('users.usage.chart')" :describedby="`${uid}-help`" :valuetext="valuetext" data-test="usage-chart" @choose="cursor = $event" />
          <p class="axis" aria-hidden="true"><span>{{ startLabel(usage.range, usage.from) }}</span><span>{{ t('users.usage.now') }}</span></p>
          <p :id="`${uid}-help`" class="visually-hidden">{{ t('users.usage.help') }}</p>
        </div>

        <section v-if="of.listeners.length">
          <h3 class="usage-sub">{{ t('users.usage.listeners') }}</h3>
          <ul class="usage-listeners">
            <li v-for="l in of.listeners" :key="l.id ?? -1" data-test="usage-listener">
              <span :class="{ name: l.id !== undefined }">{{ l.id === undefined ? t('users.usage.unshared') : (l.name ?? `#${l.id}`) }}</span>
              <UsageAmount :traffic="l.traffic" />
            </li>
          </ul>
        </section>
      </template>

      <div class="usage-actions">
        <button type="button" class="ui-btn" data-test="usage-close" @click="emit('close')">{{ t('users.usage.close') }}</button>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.usage-dialog {
  --btn-bg: var(--bg-elevated);
  margin: auto;
  width: min(92vw, 34rem);
  max-height: 90vh;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-card);
}

.usage-dialog::backdrop {
  background: var(--scrim);
  backdrop-filter: blur(2px);
}

.usage {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 24px;
}

.usage-title {
  font-size: 1.05rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.usage-title:focus {
  outline: none;
}

.ranges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.usage-error {
  margin: 0;
  font-size: 0.82rem;
  color: var(--danger);
}

.totals {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 32px;
  margin: 0;
}

.totals dt {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.78rem;
  color: var(--text-secondary);
}

.totals dd {
  margin: 2px 0 0;
  font-family: var(--font-mono);
  font-size: 1.5rem;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.03em;
}

.swatch {
  width: 10px;
}

.swatch--down {
  height: 10px;
  border-radius: 2px;
  background: var(--accent);
}

.swatch--up {
  border-top: 2px dashed var(--warning);
}

.scale,
.axis {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 2px 12px;
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
}

/* Two lines tall on a phone, so the chart doesn't move as a point is chosen. */
.scale {
  align-content: flex-end;
  min-height: 1.4em;
  margin-bottom: 8px;
  line-height: 1.4;
}

.axis {
  margin-top: 6px;
}

.usage-sub {
  margin: 0 0 4px;
  font-size: 0.8rem;
  font-weight: 500;
  color: var(--text-secondary);
}

.usage-listeners {
  margin: 0;
  padding: 0;
  list-style: none;
}

.usage-listeners li {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 2px 16px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border);
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.usage-listeners li:last-child {
  border-bottom: none;
}

.usage-listeners .name {
  min-width: 0;
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
  color: var(--text-primary);
}

.usage-actions {
  display: flex;
  justify-content: flex-end;
}

@media (max-width: 768px), (pointer: coarse) {
  .ranges .ui-btn {
    flex: 1;
    min-height: 44px;
    white-space: nowrap;
  }
}

@media (max-width: 480px) {
  .usage {
    padding: 16px;
  }

  .scale {
    min-height: 2.8em;
  }
}
</style>
