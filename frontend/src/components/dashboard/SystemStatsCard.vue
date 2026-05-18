<script setup lang="ts">
import { computed } from 'vue'
import type { SystemStats } from '../../types/api'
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

const gauges = computed<Gauge[]>(() => {
  const s = props.stats
  const memPct = s.memory.total > 0 ? (s.memory.used / s.memory.total) * 100 : 0
  const swapPct = s.swap.total > 0 ? (s.swap.used / s.swap.total) * 100 : 0
  const diskPct = s.disk.total > 0 ? (s.disk.used / s.disk.total) * 100 : 0

  return [
    {
      label: 'CPU',
      percent: s.cpu.usage,
      detail: `${s.cpu.cores} cores`,
      color: gaugeColor(s.cpu.usage),
    },
    {
      label: 'RAM',
      percent: memPct,
      detail: `${formatBytes(s.memory.used)} / ${formatBytes(s.memory.total)}`,
      color: gaugeColor(memPct),
    },
    {
      label: 'Swap',
      percent: swapPct,
      detail: `${formatBytes(s.swap.used)} / ${formatBytes(s.swap.total)}`,
      color: gaugeColor(swapPct),
    },
    {
      label: 'Disk',
      percent: diskPct,
      detail: `${formatBytes(s.disk.used)} / ${formatBytes(s.disk.total)}`,
      color: gaugeColor(diskPct),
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
  const l = props.stats.load
  return `${l[0].toFixed(2)}  ${l[1].toFixed(2)}  ${l[2].toFixed(2)}`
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
  grid-template-columns: repeat(4, 1fr);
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
