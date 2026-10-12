<script setup lang="ts">
import { shallowRef, computed, onMounted } from 'vue'
import type { Configs, VersionInfo } from '../types/api'
import { useApi } from '../composables/useApi'
import { useTraffic, useMemory, useConnections, TRAFFIC_HISTORY } from '../composables/streams'
import { useServerStore } from '../stores/server'
import TrafficCard from '../components/dashboard/TrafficCard.vue'
import InstanceCard from '../components/dashboard/InstanceCard.vue'
import ListenersCard from '../components/dashboard/ListenersCard.vue'

const { fetchVersion, fetchConfigs } = useApi()
const { state: traffic, status: trafficStatus } = useTraffic()
const { state: memory } = useMemory()
const { state: connections } = useConnections()
const serverStore = useServerStore()

const version = shallowRef<VersionInfo | null>(null)
const configs = shallowRef<Configs | null>(null)
const loadError = shallowRef<string | null>(null)

const useMock = import.meta.env.VITE_MOCK === 'true'
const controller = computed(() => {
  if (useMock) return 'mock'
  const url = serverStore.getResolvedUrl()
  if (!url) return '—'
  try {
    return new URL(url).host
  } catch {
    return url
  }
})

onMounted(async () => {
  try {
    ;[version.value, configs.value] = await Promise.all([fetchVersion(), fetchConfigs()])
  } catch (e) {
    loadError.value = (e as Error).message
  }
})
</script>

<template>
  <div class="dashboard">
    <header class="page-header">
      <h1 class="page-title">Dashboard</h1>
      <p class="page-subtitle">Live traffic and listener activity</p>
    </header>

    <div v-if="loadError" class="error-banner">
      {{ loadError }}
    </div>

    <TrafficCard
      :traffic="traffic"
      :capacity="TRAFFIC_HISTORY"
      :status="trafficStatus"
      :upload-total="connections?.uploadTotal ?? null"
      :download-total="connections?.downloadTotal ?? null"
    />

    <div class="dashboard-grid">
      <InstanceCard
        :version="version"
        :configs="configs"
        :controller="controller"
        :memory="memory?.inuse ?? null"
        :active-connections="connections?.connections.length ?? null"
        :untracked="connections?.untracked ?? null"
      />
      <ListenersCard :connections="connections?.connections ?? []" />
    </div>
  </div>
</template>

<style scoped>
.dashboard {
  animation: fade-in 0.4s ease both;
}

.dashboard-grid {
  display: grid;
  /* rem-based so the side column scales with the root font-size on large
     monitors (see breakpoints in assets/main.css). */
  grid-template-columns: 20rem 1fr;
  gap: 20px;
  align-items: start;
  margin-top: 20px;
}

@media (max-width: 900px) {
  .dashboard-grid {
    grid-template-columns: 1fr;
  }
}
</style>
