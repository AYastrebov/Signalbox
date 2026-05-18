<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import type { PeerInfo, TunnelInfo } from '../types/api'
import { useApi } from '../composables/useApi'
import { useWebSocket } from '../composables/useWebSocket'
import { isOnline } from '../utils/format'
import PeerCard from '../components/peers/PeerCard.vue'

const { fetchPeers } = useApi()
const { tunnels, connect } = useWebSocket()

const peers = ref<PeerInfo[]>([])
const loadError = ref<string | null>(null)

onMounted(async () => {
  try {
    peers.value = await fetchPeers()
  } catch (e) {
    loadError.value = (e as Error).message
  }
  connect()
})

function findPeerStats(peer: PeerInfo, tunnelList: TunnelInfo[]) {
  for (const t of tunnelList) {
    const match = t.peers.find((p) => p.public_key === peer.public_key)
    if (match) return match
  }
  return undefined
}

const onlineCount = computed(() =>
  peers.value.filter((p) => {
    const stats = findPeerStats(p, tunnels.value)
    return isOnline(stats?.latest_handshake)
  }).length
)
</script>

<template>
  <div class="peers-page">
    <header class="page-header">
      <div class="header-text">
        <h1 class="page-title">Peers</h1>
        <p class="page-subtitle">
          {{ peers.length }} configured
          <span class="online-count">{{ onlineCount }} online</span>
        </p>
      </div>
    </header>

    <div v-if="loadError" class="error-banner">
      {{ loadError }}
    </div>

    <div v-if="peers.length > 0" class="peers-grid">
      <PeerCard
        v-for="peer in peers"
        :key="peer.id"
        :peer="peer"
        :stats="findPeerStats(peer, tunnels)"
      />
    </div>

    <div v-else-if="!loadError" class="empty-state">
      <span class="empty-icon">
        <svg width="40" height="40" viewBox="0 0 40 40" fill="none">
          <circle cx="20" cy="20" r="18" stroke="var(--text-muted)" stroke-width="1.5" stroke-dasharray="4 4"/>
          <circle cx="20" cy="16" r="6" stroke="var(--text-muted)" stroke-width="1.5"/>
          <path d="M10 33c0-5 4-9 10-9s10 4 10 9" stroke="var(--text-muted)" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
      </span>
      <span class="empty-text">No peers configured</span>
    </div>
  </div>
</template>

<style scoped>
.peers-page {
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

.online-count {
  color: var(--accent);
  font-weight: 500;
  margin-left: 6px;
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

.peers-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 16px;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 60px 20px;
  color: var(--text-muted);
}

.empty-text {
  font-size: 0.9rem;
}
</style>
