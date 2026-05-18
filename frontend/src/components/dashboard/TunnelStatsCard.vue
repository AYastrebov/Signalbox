<script setup lang="ts">
import type { TunnelInfo } from '../../types/api'
import DataCard from '../common/DataCard.vue'
import TunnelStatsOverview from './TunnelStatsOverview.vue'
import TunnelPeersTable from './TunnelPeersTable.vue'

defineProps<{
  tunnels: TunnelInfo[]
  connected: boolean
}>()
</script>

<template>
  <DataCard title="Live Statistics">
    <template #header-actions>
      <div class="ws-status">
        <span class="ws-dot" :class="{ connected }" />
        <span class="ws-label">{{ connected ? 'Live' : 'Connecting...' }}</span>
      </div>
    </template>

    <TunnelStatsOverview :tunnels="tunnels" />
    <TunnelPeersTable :tunnels="tunnels" />
  </DataCard>
</template>

<style scoped>
.ws-status {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ws-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-muted);
  transition: background 0.3s;
}

.ws-dot.connected {
  background: var(--online);
  box-shadow: 0 0 6px var(--accent-glow-strong);
  animation: pulse-glow 2s ease-in-out infinite;
}

.ws-label {
  font-family: var(--font-mono);
  font-size: 0.68rem;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
</style>
