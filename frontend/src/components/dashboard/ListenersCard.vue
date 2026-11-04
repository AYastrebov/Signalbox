<script setup lang="ts">
import { computed } from 'vue'
import DataCard from '../common/DataCard.vue'
import { useSettingsStore } from '../../stores/settings'
import { formatBytes } from '../../utils/format'
import type { Connection } from '../../types/api'

// Live connections grouped by the listener that accepted them. `inbounds`
// (listener names from /rules) adds idle listeners, so a listener that stops
// getting traffic stays visible at zero. The flow diagram in spec 17
// replaces this card.
const props = defineProps<{ connections: Connection[]; inbounds: string[] }>()

const settings = useSettingsStore()

interface ListenerRow {
  name: string
  /** Inbound protocol, known once a connection has arrived. */
  protocol: string
  count: number
  bytes: number
}

const listeners = computed(() => {
  const byName = new Map<string, ListenerRow>()
  const row = (name: string) => {
    let entry = byName.get(name)
    if (!entry) {
      entry = { name, protocol: '', count: 0, bytes: 0 }
      byName.set(name, entry)
    }
    return entry
  }
  for (const name of props.inbounds) row(name)
  for (const c of props.connections) {
    const entry = row(c.metadata.inboundName)
    entry.protocol ||= c.metadata.type
    entry.count++
    entry.bytes += c.upload + c.download
  }
  return [...byName.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
})

const maxCount = computed(() => Math.max(1, ...listeners.value.map((l) => l.count)))
</script>

<template>
  <DataCard title="Listeners">
    <p v-if="listeners.length === 0" class="empty">No listeners reported yet.</p>
    <ul v-else class="list">
      <li v-for="l in listeners" :key="l.name" class="item" :class="{ idle: l.count === 0 }">
        <div class="item-head">
          <span class="name">{{ l.name }}</span>
          <span class="protocol">{{ l.protocol }}</span>
          <span class="count">{{ l.count }} <span class="unit">conn</span></span>
        </div>
        <div class="bar" aria-hidden="true">
          <span class="bar-fill" :style="{ width: `${(l.count / maxCount) * 100}%` }" />
        </div>
        <span class="bytes">{{
          l.count === 0 ? 'idle' : `${formatBytes(l.bytes, settings.byteUnits)} on open connections`
        }}</span>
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

.name {
  font-family: var(--font-mono);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.protocol {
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

.idle .count {
  color: var(--text-muted);
}

.bytes {
  font-family: var(--font-mono);
  font-size: 0.7rem;
  color: var(--text-muted);
}
</style>
