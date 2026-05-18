<script setup lang="ts">
import { shallowRef, computed, onMounted } from 'vue'
import type { PeerInfo, PeerStat } from '../types/api'
import { useApi } from '../composables/useApi'
import { useWebSocket } from '../composables/useWebSocket'
import { useNow } from '../composables/useNow'
import { isOnline } from '../utils/format'
import PeerCard from '../components/peers/PeerCard.vue'

const { fetchPeers } = useApi()
const { tunnels } = useWebSocket()
const now = useNow()

const peers = shallowRef<PeerInfo[]>([])
const loadError = shallowRef<string | null>(null)

onMounted(async () => {
  try {
    peers.value = await fetchPeers()
  } catch (e) {
    loadError.value = (e as Error).message
  }
})

// One pass over all tunnels per WS frame, lookup by public_key is O(1).
const statsByKey = computed<Map<string, PeerStat>>(() => {
  const map = new Map<string, PeerStat>()
  for (const t of tunnels.value) for (const p of t.peers) map.set(p.public_key, p)
  return map
})

const onlineCount = computed(
  () => peers.value.filter((p) => isOnline(statsByKey.value.get(p.public_key)?.latest_handshake, now.value)).length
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
        :stats="statsByKey.get(peer.public_key)"
      />
    </div>

    <div v-else-if="!loadError" class="empty-state">
      <span class="empty-icon">
        <svg aria-hidden="true" width="40" height="40" viewBox="0 0 40 40" fill="none">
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

.online-count {
  color: var(--accent);
  font-weight: 500;
  margin-left: 6px;
}

.peers-grid {
  display: grid;
  /* min(20rem, 100%): floor at 20rem so cards scale with the root on 4K,
     but never wider than the viewport on tiny phones. */
  grid-template-columns: repeat(auto-fill, minmax(min(20rem, 100%), 1fr));
  gap: 18px;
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
