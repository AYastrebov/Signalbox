<script setup lang="ts">
import { shallowRef, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import type { PeerDetail } from '../types/api'
import { useApi } from '../composables/useApi'
import { useWebSocket } from '../composables/useWebSocket'
import { useNow } from '../composables/useNow'
import { useSettingsStore } from '../stores/settings'
import { formatHandshake, isOnline } from '../utils/format'
import DataCard from '../components/common/DataCard.vue'
import StatusBadge from '../components/common/StatusBadge.vue'
import TrafficDisplay from '../components/common/TrafficDisplay.vue'

const props = defineProps<{
  id: string
}>()

const settings = useSettingsStore()
const router = useRouter()
const { fetchPeer, fetchPeerConfig, getPeerQrSrc } = useApi()
const { tunnels } = useWebSocket()
const now = useNow()

const peer = shallowRef<PeerDetail | null>(null)
const loadError = shallowRef<string | null>(null)
const qrSrc = shallowRef<string | null>(null)
const showConfig = shallowRef(false)

onMounted(async () => {
  try {
    peer.value = await fetchPeer(props.id)
    if (peer.value?.has_qr) {
      qrSrc.value = await getPeerQrSrc(props.id)
    }
  } catch (e) {
    loadError.value = (e as Error).message
  }
})

onUnmounted(() => {
  if (qrSrc.value) URL.revokeObjectURL(qrSrc.value)
})

const liveStats = computed(() => {
  if (!peer.value?.public_key) return null
  for (const t of tunnels.value) {
    const match = t.peers.find((p) => p.public_key === peer.value!.public_key)
    if (match) return match
  }
  return peer.value?.stats ?? null
})

const online = computed(() => isOnline(liveStats.value?.latest_handshake, now.value))

function goBack() {
  if (window.history.length > 1) router.back()
  else router.push({ name: 'peers' })
}

async function downloadConfig() {
  try {
    const configText = await fetchPeerConfig(props.id)
    const blob = new Blob([configText], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${peer.value?.id || props.id}.conf`
    a.click()
    URL.revokeObjectURL(url)
  } catch (e) {
    loadError.value = (e as Error).message
  }
}
</script>

<template>
  <div class="peer-detail">
    <button class="back-btn" @click="goBack">
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
        <path d="M10 3L5 8l5 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      Back to Peers
    </button>

    <div v-if="loadError" class="error-banner">
      {{ loadError }}
    </div>

    <template v-if="peer">
      <header class="detail-header">
        <div class="header-info">
          <h1 class="peer-name">{{ peer.name }}</h1>
          <span class="peer-id">{{ peer.id }}</span>
        </div>
        <StatusBadge :online="online" />
      </header>

      <div class="detail-grid">
        <div class="col-info">
          <DataCard title="Connection">
            <div class="info-rows">
              <div class="info-row">
                <span class="info-label">Address</span>
                <span class="info-value mono">{{ peer.address || '-' }}</span>
              </div>
              <div class="info-row">
                <span class="info-label">Public Key</span>
                <span class="info-value mono key-val">{{ peer.public_key }}</span>
              </div>
              <div v-if="liveStats" class="info-row">
                <span class="info-label">Endpoint</span>
                <span class="info-value mono">{{ liveStats.endpoint || '-' }}</span>
              </div>
              <div v-if="liveStats" class="info-row">
                <span class="info-label">Last Handshake</span>
                <span class="info-value">{{ formatHandshake(liveStats.latest_handshake, now, settings.dateFormat) }}</span>
              </div>
            </div>
          </DataCard>

          <DataCard v-if="liveStats" title="Traffic">
            <TrafficDisplay :rx="liveStats.transfer_rx" :tx="liveStats.transfer_tx" />
          </DataCard>

          <DataCard title="Actions">
            <div class="actions">
              <button v-if="peer.has_config" class="action-btn primary" @click="downloadConfig">
                <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none">
                  <path d="M7 1v9M4 7l3 3 3-3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
                  <path d="M1 11v1.5a.5.5 0 00.5.5h11a.5.5 0 00.5-.5V11" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
                </svg>
                Download Config
              </button>
              <button v-if="peer.has_config" class="action-btn" @click="showConfig = !showConfig">
                <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none">
                  <rect x="1" y="2" width="12" height="10" rx="1.5" stroke="currentColor" stroke-width="1.3"/>
                  <path d="M4 5.5h6M4 8h4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
                </svg>
                {{ showConfig ? 'Hide' : 'Show' }} Config
              </button>
            </div>
          </DataCard>

          <DataCard v-if="showConfig && peer.config" title="Configuration">
            <pre class="config-block">{{ peer.config }}</pre>
          </DataCard>
        </div>

        <div class="col-qr">
          <DataCard v-if="qrSrc" title="QR Code">
            <div class="qr-wrapper">
              <img :src="qrSrc" alt="QR code" class="qr-image" />
              <p class="qr-hint">Scan with AmneziaVPN app</p>
            </div>
          </DataCard>
        </div>
      </div>
    </template>

    <div v-else-if="!loadError" class="loading">
      <div class="skeleton-card" />
    </div>
  </div>
</template>

<style scoped>
.peer-detail {
  animation: fade-in 0.4s ease both;
}

.back-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 10px 4px 10px 0;
  background: none;
  border: none;
  color: var(--text-secondary);
  font-family: var(--font-display);
  font-size: 0.85rem;
  cursor: pointer;
  transition: color 0.2s;
  margin-bottom: 12px;
}

.back-btn:hover {
  color: var(--accent);
}

.detail-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 24px;
}

.header-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.peer-name {
  font-size: 1.5rem;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.peer-id {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  color: var(--text-muted);
}

.detail-grid {
  display: grid;
  /* rem-based so the QR column scales with the root on large monitors. */
  grid-template-columns: 1fr 17rem;
  gap: 20px;
  align-items: start;
}

.col-info {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.info-rows {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.info-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
}

.info-label {
  font-size: 0.82rem;
  color: var(--text-secondary);
  flex-shrink: 0;
}

.info-value {
  font-size: 0.85rem;
  color: var(--text-primary);
  font-weight: 500;
  text-align: right;
  min-width: 0;
}

.info-value.mono {
  font-family: var(--font-mono);
  font-size: 0.76rem;
}

.key-val {
  word-break: break-all;
  max-width: 320px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.action-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 10px 18px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s;
}

.action-btn:hover {
  border-color: var(--border-accent);
  color: var(--text-primary);
  background: var(--bg-hover);
}

.action-btn.primary {
  background: var(--accent-glow);
  border-color: var(--border-accent);
  color: var(--accent);
}

.action-btn.primary:hover {
  background: var(--accent-glow-strong);
  color: var(--text-primary);
}

.config-block {
  font-family: var(--font-mono);
  font-size: 0.75rem;
  line-height: 1.6;
  color: var(--text-secondary);
  background: var(--bg-deep);
  padding: 16px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  overflow-x: auto;
  white-space: pre;
}

.qr-wrapper {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.qr-image {
  width: 100%;
  max-width: 240px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
}

.qr-hint {
  font-size: 0.72rem;
  color: var(--text-muted);
  text-align: center;
}

.loading {
  padding: 40px 0;
}

.skeleton-card {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  height: 300px;
  animation: pulse-glow 1.5s ease-in-out infinite;
}

@media (max-width: 768px) {
  .detail-grid {
    grid-template-columns: 1fr;
  }

  .col-qr {
    order: -1;
  }

  .qr-image {
    max-width: 280px;
  }

  .actions {
    gap: 8px;
  }

  .action-btn {
    flex: 1 1 calc(50% - 4px);
    justify-content: center;
  }
}

@media (max-width: 540px) {
  .info-row {
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }

  .info-value {
    text-align: left;
    width: 100%;
  }

  .key-val {
    max-width: 100%;
  }

  .peer-name {
    font-size: 1.35rem;
  }

  .detail-header {
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
  }

  .action-btn {
    flex: 1 1 100%;
  }

  .config-block {
    font-size: 0.72rem;
    padding: 12px;
  }
}
</style>
