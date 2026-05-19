<script setup lang="ts">
import type { TunnelInfo } from '../../types/api'
import { useNow } from '../../composables/useNow'
import { useSettingsStore } from '../../stores/settings'
import { formatBytes, formatHandshake, isOnline } from '../../utils/format'
import StatusBadge from '../common/StatusBadge.vue'

defineProps<{
  tunnels: TunnelInfo[]
}>()

const settings = useSettingsStore()
const now = useNow()
</script>

<template>
  <div v-if="tunnels.length > 0" class="peers-table">
    <div class="table-header">
      <span class="col-status">Status</span>
      <span class="col-key">Public Key</span>
      <span class="col-endpoint">Endpoint</span>
      <span class="col-handshake">Handshake</span>
      <span class="col-traffic">Traffic</span>
    </div>
    <template v-for="tunnel in tunnels" :key="tunnel.name">
      <div
        v-for="peer in tunnel.peers"
        :key="`${tunnel.name}:${peer.public_key}`"
        class="table-row"
      >
        <span class="col-status">
          <StatusBadge :online="isOnline(peer.latest_handshake, now)" />
        </span>
        <span class="col-key mono">{{ peer.public_key.slice(0, 12) }}...</span>
        <span class="col-endpoint mono">{{ peer.endpoint || '-' }}</span>
        <span class="col-handshake">{{ formatHandshake(peer.latest_handshake, now, settings.dateFormat) }}</span>
        <span class="col-traffic mono">
          <span class="rx-val">{{ formatBytes(peer.transfer_rx, settings.byteUnits) }}</span>
          <span class="traffic-sep">/</span>
          <span class="tx-val">{{ formatBytes(peer.transfer_tx, settings.byteUnits) }}</span>
        </span>
      </div>
    </template>
  </div>
</template>

<style scoped>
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
    grid-template-columns: 96px 1fr 140px;
  }

  .col-handshake,
  .col-traffic {
    display: none;
  }
}

/* Below this width the grid table becomes a stacked card list so every column
   stays readable on phones. */
@media (max-width: 600px) {
  .table-header {
    display: none;
  }

  .table-row {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 8px 14px;
    padding: 14px 0;
  }

  .table-row:hover {
    margin: 0;
    padding-left: 0;
    padding-right: 0;
    background: transparent;
  }

  .col-status {
    grid-column: 1 / -1;
  }

  .col-key {
    grid-column: 1 / -1;
    word-break: break-all;
    font-size: 0.78rem;
  }

  .col-endpoint,
  .col-handshake,
  .col-traffic {
    display: flex;
    align-items: baseline;
    gap: 8px;
    grid-column: 1 / -1;
  }

  .col-endpoint::before {
    content: 'endpoint';
  }

  .col-handshake::before {
    content: 'handshake';
  }

  .col-traffic::before {
    content: 'traffic';
  }

  .col-endpoint::before,
  .col-handshake::before,
  .col-traffic::before {
    font-family: var(--font-mono);
    font-size: 0.62rem;
    color: var(--text-muted);
    text-transform: uppercase;
    letter-spacing: 0.08em;
    flex-shrink: 0;
    width: 72px;
  }
}
</style>
