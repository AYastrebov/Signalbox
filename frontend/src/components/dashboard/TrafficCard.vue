<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import DataCard from '../common/DataCard.vue'
import TrafficChart from './TrafficChart.vue'
import { useSettingsStore } from '../../stores/settings'
import { formatBytes, formatRate } from '../../utils/format'
import type { TrafficState } from '../../composables/streams'
import type { StreamStatus } from '../../composables/useStream'
import type { TrafficFrame } from '../../types/api'
import { trafficStats } from '../../utils/trafficStats'

const props = defineProps<{
  traffic: TrafficState
  capacity: number
  status: StreamStatus
  uploadTotal: number | null
  downloadTotal: number | null
}>()

const { t } = useI18n()
const settings = useSettingsStore()

const down = computed(() => formatRate(props.traffic.latest?.down ?? 0, settings.byteUnits))
const up = computed(() => formatRate(props.traffic.latest?.up ?? 0, settings.byteUnits))
const total = (n: number | null) =>
  t('dashboard.traffic.total', { size: n === null ? '—' : formatBytes(n, settings.byteUnits) })

const statusLabel = computed(() => {
  switch (props.status) {
    case 'open':
      return t('dashboard.traffic.status.live')
    case 'connecting':
    case 'idle':
      return t('dashboard.traffic.status.connecting')
    case 'reconnecting':
      return t('dashboard.traffic.status.reconnecting')
    default:
      return t('dashboard.traffic.status.offline')
  }
})

// Hovering the chart freezes it, so the crosshair reads a stable sample.
const cursor = shallowRef<number | null>(null)
const frozen = shallowRef<TrafficFrame[] | null>(null)
const shown = computed(() => frozen.value ?? props.traffic.history)

function onHover(i: number | null) {
  if (i === null) {
    cursor.value = null
    frozen.value = null
    return
  }
  if (!frozen.value) frozen.value = props.traffic.history
  cursor.value = i
}

const readout = computed(() => {
  const i = cursor.value
  if (i === null) return null
  const list = shown.value
  const pad = Math.max(0, props.capacity - list.length)
  const s = list[i - pad]
  if (!s) return null
  const ago = props.capacity - 1 - i
  const time = t('units.seconds', { n: ago })
  return {
    ago,
    time,
    when: ago === 0 ? t('dashboard.traffic.now') : t('dashboard.traffic.ago', { time }),
    down: formatRate(s.down, settings.byteUnits),
    up: formatRate(s.up, settings.byteUnits),
  }
})

const stats = computed(() => trafficStats(props.traffic.history))
const fmt = (n: number) => formatRate(n, settings.byteUnits)

// The slider's name stays short; the numbers go in its value text.
const chartLabel = computed(() => t('dashboard.traffic.chartLabel', { n: props.capacity }, props.capacity))
const axisStart = computed(() => t('dashboard.traffic.ago', { time: t('units.seconds', { n: props.capacity }) }))
const valueText = computed(() => {
  const r = readout.value
  if (r) {
    const sample = { down: r.down, up: r.up }
    return r.ago === 0
      ? t('dashboard.traffic.spokenNow', sample)
      : t('dashboard.traffic.spokenAgo', { ...sample, time: r.time })
  }
  const s = stats.value
  return t('dashboard.traffic.spokenLive', {
    down: down.value,
    up: up.value,
    peakDown: fmt(s.down.peak),
    peakUp: fmt(s.up.peak),
    avgDown: fmt(s.down.avg),
    avgUp: fmt(s.up.avg),
  })
})
</script>

<template>
  <DataCard :title="t('dashboard.traffic.title')">
    <template #header-actions>
      <span class="live" :class="{ off: status !== 'open' }">
        <span class="live-dot" aria-hidden="true" />
        {{ statusLabel }}
      </span>
    </template>

    <div class="rates">
      <div class="rate">
        <span class="rate-label"><span class="swatch swatch-down" aria-hidden="true" />{{ t('dashboard.traffic.download') }}</span>
        <span class="rate-value">{{ down }}</span>
        <span class="rate-total">{{ total(downloadTotal) }}</span>
      </div>
      <div class="rate">
        <span class="rate-label"><span class="swatch swatch-up" aria-hidden="true" />{{ t('dashboard.traffic.upload') }}</span>
        <span class="rate-value">{{ up }}</span>
        <span class="rate-total">{{ total(uploadTotal) }}</span>
      </div>
    </div>

    <dl class="stats" :aria-label="t('dashboard.traffic.window')">
      <div class="stat">
        <dt>{{ t('dashboard.traffic.peak') }}</dt>
        <dd><span class="down">↓ {{ fmt(stats.down.peak) }}</span> <span class="up">↑ {{ fmt(stats.up.peak) }}</span></dd>
      </div>
      <div class="stat">
        <dt>{{ t('dashboard.traffic.average') }}</dt>
        <dd><span class="down">↓ {{ fmt(stats.down.avg) }}</span> <span class="up">↑ {{ fmt(stats.up.avg) }}</span></dd>
      </div>
    </dl>

    <TrafficChart
      :history="shown"
      :capacity="capacity"
      :label="chartLabel"
      :cursor="cursor"
      describedby="traffic-chart-keys"
      :valuetext="valueText"
      @hover="onHover"
    />
    <p id="traffic-chart-keys" class="visually-hidden">
      {{ t('dashboard.traffic.keys') }}
    </p>
    <div class="axis" aria-hidden="true">
      <span>{{ axisStart }}</span>
      <span v-if="readout" class="readout">
        {{ readout.when }} · <span class="down">↓ {{ readout.down }}</span> · <span class="up">↑ {{ readout.up }}</span> · {{ t('dashboard.traffic.paused') }}
      </span>
      <span>{{ t('dashboard.traffic.now') }}</span>
    </div>
  </DataCard>
</template>

<style scoped>
.live {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--font-mono);
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--accent);
}

.live.off {
  color: var(--warning);
}

.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  animation: pulse-glow 2s ease-in-out infinite;
}

.rates {
  display: flex;
  flex-wrap: wrap;
  gap: 16px 48px;
  margin-bottom: 18px;
}

.rate {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.rate-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 0.78rem;
  color: var(--text-secondary);
}

.swatch {
  width: 14px;
  height: 0;
  border-top: 2px solid;
}

.swatch-down {
  border-color: var(--accent);
}

.swatch-up {
  border-color: var(--warning);
  border-top-style: dashed;
}

.rate-value {
  font-family: var(--font-mono);
  font-size: 1.9rem;
  font-weight: 500;
  letter-spacing: -0.03em;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
}

.rate-total {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--text-muted);
}

.stats {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 28px;
  margin: -6px 0 14px;
}

.stat {
  display: flex;
  gap: 8px;
  align-items: baseline;
}

.stat dt {
  font-size: 0.72rem;
  color: var(--text-muted);
}

.stat dd {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.74rem;
}

.down {
  color: var(--accent);
}

.up {
  color: var(--warning);
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.readout {
  color: var(--text-secondary);
}

.axis {
  display: flex;
  gap: 8px;
  justify-content: space-between;
  margin-top: 6px;
  font-family: var(--font-mono);
  font-size: 0.65rem;
  color: var(--text-muted);
}

@media (max-width: 480px) {
  .rate-value {
    font-size: 1.5rem;
  }
}
</style>
