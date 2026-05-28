<script setup lang="ts">
import { shallowRef, computed, onMounted } from 'vue'
import type { PeerInfo, PeerStat } from '../types/api'
import { useApi } from '../composables/useApi'
import { useWebSocket } from '../composables/useWebSocket'
import { useNow } from '../composables/useNow'
import { usePeerFilter } from '../composables/usePeerFilter'
import PeerCard from '../components/peers/PeerCard.vue'
import PeersToolbar from '../components/peers/PeersToolbar.vue'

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

const { filtered, counts, q, sort, status, setQuery } = usePeerFilter(peers, statsByKey, now)

const activeFilters = computed(() => q.value || status.value !== 'all')
</script>

<template>
  <div class="peers-page">
    <header class="page-header">
      <div class="header-text">
        <h1 class="page-title">Peers</h1>
        <p class="page-subtitle">
          {{ peers.length }} configured
          <span class="online-count">{{ counts.online }} online</span>
        </p>
      </div>
    </header>

    <div v-if="loadError" class="error-banner">
      {{ loadError }}
    </div>

    <template v-if="peers.length > 0">
      <PeersToolbar
        :q="q"
        :sort="sort"
        :status="status"
        :counts="counts"
        @update="setQuery"
      />

      <div v-if="filtered.length > 0" class="peers-grid">
        <PeerCard
          v-for="peer in filtered"
          :key="peer.id"
          :peer="peer"
          :stats="statsByKey.get(peer.public_key)"
        />
      </div>

      <div v-else class="empty-state">
        <span class="empty-icon">
          <svg aria-hidden="true" width="40" height="40" viewBox="0 0 40 40" fill="none">
            <circle cx="20" cy="20" r="18" stroke="var(--text-muted)" stroke-width="1.5" stroke-dasharray="4 4"/>
            <circle cx="20" cy="16" r="6" stroke="var(--text-muted)" stroke-width="1.5"/>
            <path d="M10 33c0-5 4-9 10-9s10 4 10 9" stroke="var(--text-muted)" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
        </span>
        <span class="empty-text">No peers match your filter</span>
        <button v-if="activeFilters" class="btn clear-btn" @click="setQuery({ q: '', status: 'all' })">
          Clear filters
        </button>
      </div>
    </template>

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

.clear-btn {
  margin-top: 4px;
  padding: 7px 16px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: var(--font-display);
  font-size: 0.8rem;
  cursor: pointer;
  transition: all 0.2s;
}

.clear-btn:hover {
  background: var(--bg-hover);
  border-color: var(--border-accent);
  color: var(--text-primary);
}
</style>
