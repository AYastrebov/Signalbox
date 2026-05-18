<script setup lang="ts">
import { ref, onMounted } from 'vue'
import type { ServerInfo } from '../types/api'
import { useApi } from '../composables/useApi'
import { useWebSocket } from '../composables/useWebSocket'
import ServerInfoCard from '../components/dashboard/ServerInfoCard.vue'
import TunnelStatsCard from '../components/dashboard/TunnelStatsCard.vue'
import SystemStatsCard from '../components/dashboard/SystemStatsCard.vue'

const { fetchServer } = useApi()
const { tunnels, system, connected, connect } = useWebSocket()

const server = ref<ServerInfo | null>(null)
const loadError = ref<string | null>(null)

onMounted(async () => {
  try {
    server.value = await fetchServer()
  } catch (e) {
    loadError.value = (e as Error).message
  }
  connect()
})
</script>

<template>
  <div class="dashboard">
    <header class="page-header">
      <h1 class="page-title">Dashboard</h1>
      <p class="page-subtitle">Server overview and live tunnel statistics</p>
    </header>

    <div v-if="loadError" class="error-banner">
      {{ loadError }}
    </div>

    <SystemStatsCard v-if="system" :stats="system" />

    <div class="dashboard-grid">
      <div class="col-sidebar">
        <ServerInfoCard v-if="server" :server="server" />
        <div v-else class="skeleton-card" />
      </div>
      <div class="col-main">
        <TunnelStatsCard :tunnels="tunnels" :connected="connected" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.dashboard {
  animation: fade-in 0.4s ease both;
}

.page-header {
  margin-bottom: 28px;
}

.page-title {
  font-size: 1.5rem;
  font-weight: 600;
  color: var(--text-primary);
  letter-spacing: -0.02em;
}

.page-subtitle {
  font-size: 0.85rem;
  color: var(--text-secondary);
  margin-top: 4px;
}

.error-banner {
  background: rgba(255, 71, 87, 0.1);
  border: 1px solid rgba(255, 71, 87, 0.2);
  color: var(--danger);
  padding: 12px 16px;
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 0.8rem;
  margin-bottom: 20px;
}

.dashboard-grid {
  display: grid;
  grid-template-columns: 300px 1fr;
  gap: 20px;
  align-items: start;
  margin-top: 20px;
}

.skeleton-card {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  height: 200px;
  animation: pulse-glow 1.5s ease-in-out infinite;
}

@media (max-width: 900px) {
  .dashboard-grid {
    grid-template-columns: 1fr;
  }
}
</style>
