<script setup lang="ts">
import { computed } from 'vue'
import type { TunnelInfo } from '../../types/api'
import { useNow } from '../../composables/useNow'
import { useSettingsStore } from '../../stores/settings'
import { formatBytes, isOnline } from '../../utils/format'

const props = defineProps<{
  tunnels: TunnelInfo[]
}>()

const settings = useSettingsStore()
const now = useNow()

const totalPeers = computed(() => props.tunnels.reduce((sum, t) => sum + t.peers.length, 0))

const onlinePeers = computed(() =>
  props.tunnels.reduce(
    (sum, t) => sum + t.peers.filter((p) => isOnline(p.latest_handshake, now.value)).length,
    0
  )
)

const totalRx = computed(() =>
  props.tunnels.reduce((sum, t) => sum + t.peers.reduce((s, p) => s + p.transfer_rx, 0), 0)
)

const totalTx = computed(() =>
  props.tunnels.reduce((sum, t) => sum + t.peers.reduce((s, p) => s + p.transfer_tx, 0), 0)
)
</script>

<template>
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
        <span class="stat-rx">{{ formatBytes(totalRx, settings.byteUnits) }}</span>
        <span class="stat-sep">/</span>
        <span class="stat-tx">{{ formatBytes(totalTx, settings.byteUnits) }}</span>
      </div>
      <span class="stat-label">Total RX / TX</span>
    </div>
  </div>
</template>

<style scoped>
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

@media (max-width: 900px) {
  .stats-overview {
    grid-template-columns: 1fr;
    gap: 12px;
  }
}
</style>
