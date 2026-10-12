<script setup lang="ts">
import { computed } from 'vue'
import DataCard from '../common/DataCard.vue'
import { useSettingsStore } from '../../stores/settings'
import { formatBytes } from '../../utils/format'
import type { Connection } from '../../types/api'

// Live connections grouped by the listener that accepted them. Only listeners
// with at least one open connection appear — the controller doesn't list idle
// listeners. The flow diagram in spec 17 replaces this card.
const props = defineProps<{ connections: Connection[] }>()

const settings = useSettingsStore()

const listeners = computed(() => {
  const byLabel = new Map<string, { label: string; protocol: string; bind: string; count: number; bytes: number }>()
  for (const c of props.connections) {
    const label = c.metadata.inboundName
    let entry = byLabel.get(label)
    if (!entry) {
      const at = label.indexOf('@')
      entry = {
        label,
        protocol: at === -1 ? label : label.slice(0, at),
        bind: at === -1 ? '' : label.slice(at + 1),
        count: 0,
        bytes: 0,
      }
      byLabel.set(label, entry)
    }
    entry.count++
    entry.bytes += c.upload + c.download
  }
  return [...byLabel.values()].sort((a, b) => b.count - a.count)
})

const maxCount = computed(() => Math.max(1, ...listeners.value.map((l) => l.count)))
</script>

<template>
  <DataCard title="Active listeners">
    <p v-if="listeners.length === 0" class="empty">No open connections.</p>
    <ul v-else class="list">
      <li v-for="l in listeners" :key="l.label" class="item">
        <div class="item-head">
          <span class="protocol">{{ l.protocol }}</span>
          <span class="bind">{{ l.bind }}</span>
          <span class="count">{{ l.count }} <span class="unit">conn</span></span>
        </div>
        <div class="bar" aria-hidden="true">
          <span class="bar-fill" :style="{ width: `${(l.count / maxCount) * 100}%` }" />
        </div>
        <span class="bytes">{{ formatBytes(l.bytes, settings.byteUnits) }} on open connections</span>
      </li>
    </ul>
  </DataCard>
</template>

<style scoped>
.empty {
  font-size: 0.85rem;
  color: var(--text-muted);
}

.list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.item {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.item-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}

.protocol {
  font-family: var(--font-mono);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--text-primary);
}

.bind {
  font-family: var(--font-mono);
  font-size: 0.75rem;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1;
}

.count {
  font-family: var(--font-mono);
  font-size: 0.85rem;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.unit {
  font-size: 0.68rem;
  color: var(--text-muted);
}

.bar {
  height: 4px;
  border-radius: 2px;
  background: var(--bg-elevated);
  overflow: hidden;
}

.bar-fill {
  display: block;
  height: 100%;
  background: var(--accent);
  border-radius: 2px;
  transition: width 0.6s ease;
}

.bytes {
  font-family: var(--font-mono);
  font-size: 0.7rem;
  color: var(--text-muted);
}
</style>
