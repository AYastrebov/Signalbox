<script setup lang="ts">
import { computed } from 'vue'
import type { ServerInfo } from '../../types/api'
import { formatUptime } from '../../utils/format'
import DataCard from '../common/DataCard.vue'

const props = defineProps<{
  server: ServerInfo
}>()

const uptimeFormatted = computed(() => formatUptime(props.server.uptime))

const infoRows = computed(() => [
  { label: 'Mode', value: props.server.mode },
  { label: 'Server URL', value: props.server.server_url || '-' },
  { label: 'Port', value: props.server.server_port || '-' },
  { label: 'Subnet', value: props.server.internal_subnet || '-' },
  { label: 'Uptime', value: uptimeFormatted.value },
])

const versionRows = computed(() =>
  Object.entries(props.server.version).map(([k, v]) => ({
    label: k.replace(/_/g, '-'),
    value: v,
  }))
)

const awgParamRows = computed(() => {
  if (!props.server.awg_params) return []
  return Object.entries(props.server.awg_params).map(([k, v]) => ({
    label: k.toUpperCase(),
    value: v,
  }))
})
</script>

<template>
  <div class="server-info">
    <DataCard title="Server">
      <div class="info-grid">
        <div v-for="row in infoRows" :key="row.label" class="info-row">
          <span class="info-label">{{ row.label }}</span>
          <span class="info-value" :class="{ 'mode-badge': row.label === 'Mode' }">{{ row.value }}</span>
        </div>
      </div>
    </DataCard>

    <DataCard title="Version">
      <div class="info-grid">
        <div v-for="row in versionRows" :key="row.label" class="info-row">
          <span class="info-label">{{ row.label }}</span>
          <span class="info-value mono">{{ row.value }}</span>
        </div>
      </div>
    </DataCard>

    <DataCard v-if="awgParamRows.length > 0" title="AWG Parameters">
      <div class="params-grid">
        <div v-for="row in awgParamRows" :key="row.label" class="param-chip">
          <span class="param-key">{{ row.label }}</span>
          <span class="param-val">{{ row.value }}</span>
        </div>
      </div>
    </DataCard>
  </div>
</template>

<style scoped>
.server-info {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.info-grid {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.info-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.info-label {
  font-size: 0.82rem;
  color: var(--text-secondary);
  flex-shrink: 0;
}

.info-value {
  font-size: 0.85rem;
  color: var(--text-primary);
  font-weight: 500;
  text-align: right;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.info-value.mono {
  font-family: var(--font-mono);
  font-size: 0.78rem;
}

.mode-badge {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  padding: 2px 10px;
  border-radius: 4px;
  background: var(--accent-glow);
  color: var(--accent);
  border: 1px solid var(--border-accent);
}

.params-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.param-chip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 0.72rem;
}

.param-key {
  color: var(--text-muted);
  font-weight: 600;
}

.param-val {
  color: var(--text-secondary);
  word-break: break-all;
}

@media (max-width: 540px) {
  .info-row {
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
  }

  .info-value {
    text-align: left;
    width: 100%;
    white-space: normal;
    word-break: break-all;
  }
}
</style>
