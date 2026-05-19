<script setup lang="ts">
import { computed } from 'vue'
import type { PeerInfo, PeerStat } from '../../types/api'
import { useNow } from '../../composables/useNow'
import { useSettingsStore } from '../../stores/settings'
import { formatBytes, formatHandshake, isOnline } from '../../utils/format'
import StatusBadge from '../common/StatusBadge.vue'

const props = defineProps<{
  peer: PeerInfo
  stats?: PeerStat
}>()

const settings = useSettingsStore()
const now = useNow()
const online = computed(() => isOnline(props.stats?.latest_handshake, now.value))
const handshake = computed(() => formatHandshake(props.stats?.latest_handshake, now.value, settings.dateFormat))
const rxFormatted = computed(() => formatBytes(props.stats?.transfer_rx ?? 0, settings.byteUnits))
const txFormatted = computed(() => formatBytes(props.stats?.transfer_tx ?? 0, settings.byteUnits))
</script>

<template>
  <RouterLink :to="`/peers/${peer.id}`" class="peer-card" :class="{ online }">
    <div class="card-top">
      <div class="peer-identity">
        <span class="peer-name">{{ peer.name }}</span>
        <span class="peer-id">{{ peer.id }}</span>
      </div>
      <StatusBadge :online="online" />
    </div>

    <div class="card-meta">
      <div class="meta-row">
        <span class="meta-label">Address</span>
        <span class="meta-value">{{ peer.address || '-' }}</span>
      </div>
      <div class="meta-row">
        <span class="meta-label">Handshake</span>
        <span class="meta-value">{{ handshake }}</span>
      </div>
    </div>

    <div v-if="stats" class="card-traffic">
      <div class="traffic-item">
        <svg aria-hidden="true" class="traffic-arrow rx" width="10" height="10" viewBox="0 0 10 10" fill="none">
          <path d="M5 1v8M2 6l3 3 3-3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span class="traffic-val">{{ rxFormatted }}</span>
      </div>
      <div class="traffic-item">
        <svg aria-hidden="true" class="traffic-arrow tx" width="10" height="10" viewBox="0 0 10 10" fill="none">
          <path d="M5 9V1M2 4l3-3 3 3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span class="traffic-val">{{ txFormatted }}</span>
      </div>
    </div>

    <div class="card-badges">
      <span v-if="peer.has_config" class="badge">CONF</span>
      <span v-if="peer.has_qr" class="badge">QR</span>
    </div>
  </RouterLink>
</template>

<style scoped>
.peer-card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 22px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  text-decoration: none;
  color: inherit;
  transition: all 0.2s ease;
  position: relative;
  overflow: hidden;
}

.peer-card::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--text-muted);
  opacity: 0.3;
  transition: all 0.3s ease;
}

.peer-card.online::before {
  background: var(--accent);
  opacity: 1;
  box-shadow: 0 0 12px var(--accent-glow-strong);
}

.peer-card:hover {
  border-color: var(--border-accent);
  background: var(--bg-elevated);
  transform: translateY(-2px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
}

.card-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
}

.peer-identity {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.peer-name {
  font-size: 1.05rem;
  font-weight: 600;
  color: var(--text-primary);
}

.peer-id {
  font-family: var(--font-mono);
  font-size: 0.7rem;
  color: var(--text-muted);
}

.card-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.meta-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.meta-label {
  font-size: 0.75rem;
  color: var(--text-muted);
}

.meta-value {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  color: var(--text-secondary);
}

.card-traffic {
  display: flex;
  gap: 16px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}

.traffic-item {
  display: flex;
  align-items: center;
  gap: 5px;
  font-family: var(--font-mono);
  font-size: 0.75rem;
  color: var(--text-secondary);
}

.traffic-arrow.rx {
  color: var(--accent);
}

.traffic-arrow.tx {
  color: var(--warning);
}

.card-badges {
  display: flex;
  gap: 6px;
}

.badge {
  font-family: var(--font-mono);
  font-size: 0.6rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  padding: 2px 7px;
  border-radius: 3px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  color: var(--text-muted);
}
</style>
