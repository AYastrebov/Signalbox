<script setup lang="ts">
import { computed } from 'vue'
import DataCard from '../common/DataCard.vue'
import { useSettingsStore } from '../../stores/settings'
import { formatBytes } from '../../utils/format'
import type { Configs, VersionInfo } from '../../types/api'

const props = defineProps<{
  version: VersionInfo | null
  configs: Configs | null
  controller: string
  memory: number | null
  activeConnections: number | null
  /** Highest config generation seen on open connections; bumps on reload. */
  generation: number | null
}>()

const settings = useSettingsStore()

const rows = computed(() => {
  const r: Array<{ label: string; value: string }> = [
    { label: 'Version', value: props.version?.version ?? '—' },
    { label: 'Controller', value: props.controller },
    { label: 'Memory (RSS)', value: props.memory === null ? '—' : formatBytes(props.memory, settings.byteUnits) },
    { label: 'Connections', value: props.activeConnections === null ? '—' : String(props.activeConnections) },
  ]
  if (props.generation !== null) r.push({ label: 'Config generation', value: String(props.generation) })
  if (props.configs) r.push({ label: 'Log level', value: props.configs['log-level'] })
  return r
})
</script>

<template>
  <DataCard title="Instance">
    <dl class="rows">
      <div v-for="row in rows" :key="row.label" class="row">
        <dt class="label">{{ row.label }}</dt>
        <dd class="value">{{ row.value }}</dd>
      </div>
    </dl>
  </DataCard>
</template>

<style scoped>
.rows {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
}

.label {
  font-size: 0.8rem;
  color: var(--text-secondary);
  flex-shrink: 0;
}

.value {
  font-family: var(--font-mono);
  font-size: 0.82rem;
  color: var(--text-primary);
  text-align: right;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
