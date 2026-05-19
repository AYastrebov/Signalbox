<script setup lang="ts">
import { computed } from 'vue'
import type { SystemStats } from '../../types/api'
import { useSettingsStore } from '../../stores/settings'
import { formatBytes } from '../../utils/format'
import DataCard from '../common/DataCard.vue'

const props = defineProps<{
  stats: SystemStats
}>()

interface Gauge {
  label: string
  percent: number
  detail: string
  color: string
}

const settings = useSettingsStore()

const gauges = computed<Gauge[]>(() => {
  const s = props.stats
  const cpuPct = s.cpu.cores > 0 ? Math.min(100, (s.cpu.load_1m / s.cpu.cores) * 100) : 0

  return [
    {
      label: 'CPU',
      percent: cpuPct,
      detail: `${s.cpu.cores} cores · load ${s.cpu.load_1m.toFixed(2)}`,
      color: gaugeColor(cpuPct),
    },
    {
      label: 'RAM',
      percent: s.memory.used_percent,
      detail: `${formatBytes(s.memory.used_bytes, settings.byteUnits)} / ${formatBytes(s.memory.total_bytes, settings.byteUnits)}`,
      color: gaugeColor(s.memory.used_percent),
    },
    {
      label: 'Disk',
      percent: s.disk.used_percent,
      detail: `${formatBytes(s.disk.used_bytes, settings.byteUnits)} / ${formatBytes(s.disk.total_bytes, settings.byteUnits)}`,
      color: gaugeColor(s.disk.used_percent),
    },
  ]
})

function gaugeColor(pct: number): string {
  if (pct >= 90) return 'var(--danger)'
  if (pct >= 70) return 'var(--warning)'
  return 'var(--accent)'
}

function arcStyle(pct: number, color: string) {
  const clamped = Math.min(100, Math.max(0, pct))
  return {
    background: `conic-gradient(${color} ${clamped * 3.6}deg, var(--gauge-track) ${clamped * 3.6}deg)`,
  }
}

const loadAvg = computed(() => {
  const c = props.stats.cpu
  return `${c.load_1m.toFixed(2)}  ${c.load_5m.toFixed(2)}  ${c.load_15m.toFixed(2)}`
})
</script>

<template>
  <DataCard title="System">
    <div class="gauges-row">
      <div v-for="g in gauges" :key="g.label" class="gauge-item">
        <div class="gauge-ring" :style="arcStyle(g.percent, g.color)">
          <div class="gauge-inner">
            <span class="gauge-value"><span class="gauge-pct" :style="{ color: g.color }">{{ Math.round(g.percent) }}</span><span class="gauge-unit">%</span></span>
          </div>
        </div>
        <div class="gauge-meta">
          <span class="gauge-label">{{ g.label }}</span>
          <span class="gauge-detail">{{ g.detail }}</span>
        </div>
      </div>
    </div>
    <div class="load-row">
      <span class="load-label">Load avg</span>
      <span class="load-values">{{ loadAvg }}</span>
    </div>
  </DataCard>
</template>

<style scoped>
.gauges-row {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
  margin-bottom: 16px;
}

.gauge-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.gauge-ring {
  --gauge-track: var(--bg-elevated);
  width: 72px;
  height: 72px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.6s ease;
}

.gauge-inner {
  width: 54px;
  height: 54px;
  border-radius: 50%;
  background: var(--bg-surface);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.3s;
}

.gauge-value {
  display: flex;
  align-items: baseline;
  justify-content: center;
}

.gauge-pct {
  font-family: var(--font-mono);
  font-size: 1.1rem;
  font-weight: 600;
  line-height: 1;
  transition: color 0.3s;
}

.gauge-unit {
  font-family: var(--font-mono);
  font-size: 0.55rem;
  color: var(--text-muted);
  margin-left: 1px;
}

.gauge-meta {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
}

.gauge-label {
  font-family: var(--font-mono);
  font-size: 0.7rem;
  font-weight: 600;
  color: var(--text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.gauge-detail {
  font-family: var(--font-mono);
  font-size: 0.62rem;
  color: var(--text-muted);
  white-space: nowrap;
}

.load-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}

.load-label {
  font-family: var(--font-mono);
  font-size: 0.68rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.load-values {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  color: var(--text-secondary);
  letter-spacing: 0.02em;
}

@media (max-width: 500px) {
  .gauges-row {
    grid-template-columns: repeat(2, 1fr);
    gap: 16px;
  }
}
</style>
