<script setup lang="ts">
import { computed } from 'vue'
import type { TunnelInfo } from '../../types/api'
import { formatBytes, formatHandshake, isOnline } from '../../utils/format'
import DataCard from '../common/DataCard.vue'
import StatusBadge from '../common/StatusBadge.vue'

const props = defineProps<{
  tunnels: TunnelInfo[]
  connected: boolean
}>()

const totalPeers = computed(() =>
  props.tunnels.reduce((sum, t) => sum + t.peers.length, 0)
)

const onlinePeers = computed(() =>
  props.tunnels.reduce(
    (sum, t) => sum + t.peers.filter((p) => isOnline(p.latest_handshake)).length,
    0
  )
)

const totalRx = computed(() =>
  props.tunnels.reduce(
    (sum, t) => sum + t.peers.reduce((s, p) => s + p.transfer_rx, 0),
    0
  )
)

const totalTx = computed(() =>
  props.tunnels.reduce(
    (sum, t) => sum + t.peers.reduce((s, p) => s + p.transfer_tx, 0),
    0
  )
)
</script>

<template>
  <DataCard title="Live Statistics">
    <template #header-actions>
      <div class="ws-status">
        <span class="ws-dot" :class="{ connected }" />
        <span class="ws-label">{{ connected ? 'Live' : 'Connecting...' }}</span>
      </div>
    </template>

    <div class="stats-overview">
      <div class="stat-block">
        <span class="stat-number accent">{{ onlinePeers }}</span>
        <span class="stat-divider">/</span>
        <span class="stat-number">{{ totalPeers }}</span>
        <span class="stat-label">Peers Online</span>
      </div>
      <div class="stat-block">
        <span class="stat-number">{{ tunnels.length }}</span>
        <span class="stat-label">Tunnels</span>
      </div>
      <div class="stat-block">
        <div class="stat-traffic">
          <span class="stat-rx">{{ formatBytes(totalRx) }}</span>
          <span class="stat-sep">/</span>
          <span class="stat-tx">{{ formatBytes(totalTx) }}</span>
        </div>
        <span class="stat-label">Total RX / TX</span>
      </div>
    </div>

    <div v-if="tunnels.length > 0" class="peers-table">
      <div class="table-header">
        <span class="col-status">Status</span>
        <span class="col-key">Public Key</span>
        <span class="col-endpoint">Endpoint</span>
        <span class="col-handshake">Handshake</span>
        <span class="col-traffic">Traffic</span>
      </div>
      <template v-for="tunnel in tunnels" :key="tunnel.name">
        <div v-for="peer in tunnel.peers" :key="peer.public_key" class="table-row">
          <span class="col-status">
            <StatusBadge :online="isOnline(peer.latest_handshake)" />
          </span>
          <span class="col-key mono">{{ peer.public_key.slice(0, 12) }}...</span>
          <span class="col-endpoint mono">{{ peer.endpoint || '-' }}</span>
          <span class="col-handshake">{{ formatHandshake(peer.latest_handshake) }}</span>
          <span class="col-traffic mono">
            <span class="rx-val">{{ formatBytes(peer.transfer_rx) }}</span>
            <span class="traffic-sep">/</span>
            <span class="tx-val">{{ formatBytes(peer.transfer_tx) }}</span>
          </span>
        </div>
      </template>
    </div>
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

.stats-overview {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 16px;
  margin-bottom: 24px;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--border);
}

.stat-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}

.stat-number {
  font-family: var(--font-mono);
  font-size: 1.6rem;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1;
}

.stat-number.accent {
  color: var(--accent);
}

.stat-divider {
  font-family: var(--font-mono);
  font-size: 1.2rem;
  color: var(--text-muted);
  margin: 0 2px;
}

.stat-block:first-child {
  flex-direction: row;
  flex-wrap: wrap;
  justify-content: center;
}

.stat-block:first-child .stat-label {
  width: 100%;
  text-align: center;
}

.stat-traffic {
  display: flex;
  align-items: baseline;
  gap: 4px;
  font-family: var(--font-mono);
  font-size: 1rem;
  font-weight: 500;
}

.stat-rx {
  color: var(--accent);
}

.stat-sep {
  color: var(--text-muted);
  font-size: 0.85rem;
}

.stat-tx {
  color: var(--warning);
}

.stat-label {
  font-size: 0.7rem;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.peers-table {
  display: flex;
  flex-direction: column;
}

.table-header {
  display: grid;
  grid-template-columns: 100px 1fr 160px 100px 150px;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border);
  font-family: var(--font-mono);
  font-size: 0.65rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.table-row {
  display: grid;
  grid-template-columns: 100px 1fr 160px 100px 150px;
  gap: 8px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
  align-items: center;
  font-size: 0.82rem;
  transition: background 0.15s;
}

.table-row:last-child {
  border-bottom: none;
}

.table-row:hover {
  background: var(--bg-hover);
  margin: 0 -20px;
  padding-left: 20px;
  padding-right: 20px;
}

.mono {
  font-family: var(--font-mono);
  font-size: 0.76rem;
}

.col-endpoint,
.col-handshake {
  color: var(--text-secondary);
}

.rx-val {
  color: var(--accent-dim);
}

.traffic-sep {
  color: var(--text-muted);
  margin: 0 2px;
}

.tx-val {
  color: var(--warning);
  opacity: 0.8;
}

@media (max-width: 900px) {
  .table-header,
  .table-row {
    grid-template-columns: 80px 1fr 120px;
  }

  .col-handshake,
  .col-traffic {
    display: none;
  }

  .stats-overview {
    grid-template-columns: 1fr;
    gap: 12px;
  }
}
</style>
