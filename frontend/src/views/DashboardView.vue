<script setup lang="ts">
import { shallowRef, computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Configs, VersionInfo } from '../types/api'
import { useApi } from '../composables/useApi'
import { useTraffic, useMemory, useConnections, TRAFFIC_HISTORY } from '../composables/streams'
import { useServerStore } from '../stores/server'
import { getAppMode } from '../lib/app-mode'
import TrafficCard from '../components/dashboard/TrafficCard.vue'
import InstanceCard from '../components/dashboard/InstanceCard.vue'
import RouteFlowCard from '../components/dashboard/RouteFlowCard.vue'
import TopDestinationsCard from '../components/dashboard/TopDestinationsCard.vue'
import { useConnectionRates } from '../composables/useConnectionRates'
import { useInbounds } from '../composables/useInbounds'
import { useExitNames } from '../composables/useExitNames'
import { throughDirect } from '../utils/direct-routes'
import { useLatestGeneration } from '../composables/useLatestGeneration'

const { t } = useI18n()
const { fetchVersion, fetchConfigs } = useApi()
const { state: traffic, status: trafficStatus } = useTraffic()
const { state: memory } = useMemory()
const { state: connections, status: connectionsStatus } = useConnections()
const serverStore = useServerStore()

const version = shallowRef<VersionInfo | null>(null)
const configs = shallowRef<Configs | null>(null)
const loadError = shallowRef<string | null>(null)

const useMock = import.meta.env.VITE_MOCK === 'true'
// The newest generation seen; it doesn't drop back when the last
// post-reload connection closes.
const generation = useLatestGeneration(connections)
const rates = useConnectionRates(connections)
/** Listener names from /rules, so idle listeners show too. */
const { inbounds, error: inboundsError } = useInbounds(generation, connectionsStatus)
/** From /proxies: chain members, so a connection through one shows as that chain, and default routes, which are DIRECT. */
const { relays, defaults } = useExitNames(generation, connectionsStatus)
const open = computed(() => throughDirect(connections.value?.connections ?? [], defaults.value))

const controller = computed(() => {
  if (useMock) return t('dashboard.controllerMock')
  if (getAppMode() === 'hub') return t('dashboard.controllerHub')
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
    const [v, c] = await Promise.all([fetchVersion(), fetchConfigs()])
    version.value = v
    configs.value = c
  } catch (e) {
    loadError.value = (e as Error).message
  }
})
</script>

<template>
  <div class="dashboard">
    <header class="page-header">
      <h1 class="page-title">{{ t('dashboard.title') }}</h1>
      <p class="page-subtitle">{{ t('dashboard.subtitle') }}</p>
    </header>

    <div v-if="loadError || inboundsError" class="error-banner">
      {{ loadError || inboundsError }}
    </div>

    <TrafficCard
      :traffic="traffic"
      :capacity="TRAFFIC_HISTORY"
      :status="trafficStatus"
      :upload-total="connections?.uploadTotal ?? null"
      :download-total="connections?.downloadTotal ?? null"
    />

    <div class="flow-row">
      <RouteFlowCard :connections="open" :rates="rates" :inbounds="inbounds" :relays="relays" :loading="connections === null" />
    </div>

    <div class="dashboard-grid">
      <InstanceCard
        :version="version"
        :configs="configs"
        :controller="controller"
        :memory="memory?.inuse ?? null"
        :active-connections="connections?.connections.length ?? null"
        :generation="generation"
      />
      <TopDestinationsCard :connections="open" :rates="rates" />
    </div>
  </div>
</template>

<style scoped>
.dashboard {
  animation: fade-in 0.4s ease both;
}

.flow-row {
  margin-top: 20px;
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
