<script setup lang="ts">
import { computed } from 'vue'
import { useSettingsStore } from '../../stores/settings'
import { formatBytes } from '../../utils/format'

const props = defineProps<{
  down: number
  up: number
  compact?: boolean
}>()

const settings = useSettingsStore()
const rxFormatted = computed(() => formatBytes(props.down, settings.byteUnits))
const txFormatted = computed(() => formatBytes(props.up, settings.byteUnits))
</script>

<template>
  <div class="traffic" :class="{ compact }">
    <div class="traffic-row">
      <svg aria-hidden="true" class="traffic-icon rx-icon" width="12" height="12" viewBox="0 0 12 12" fill="none">
        <path d="M6 2v8M3 7l3 3 3-3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <span class="traffic-label">Down</span>
      <span class="traffic-value">{{ rxFormatted }}</span>
    </div>
    <div class="traffic-row">
      <svg aria-hidden="true" class="traffic-icon tx-icon" width="12" height="12" viewBox="0 0 12 12" fill="none">
        <path d="M6 10V2M3 5l3-3 3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <span class="traffic-label">Up</span>
      <span class="traffic-value">{{ txFormatted }}</span>
    </div>
  </div>
</template>

<style scoped>
.traffic {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.compact {
  flex-direction: row;
  gap: 14px;
}

.traffic-row {
  display: flex;
  align-items: center;
  gap: 5px;
  font-family: var(--font-mono);
  font-size: 0.78rem;
}

.rx-icon {
  color: var(--accent);
}

.tx-icon {
  color: var(--warning);
}

.traffic-label {
  color: var(--text-muted);
  font-size: 0.65rem;
  font-weight: 600;
  text-transform: uppercase;
  width: 30px;
}

.traffic-value {
  color: var(--text-secondary);
}
</style>
