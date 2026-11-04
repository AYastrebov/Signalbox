<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import type { Connection } from '../../types/api'
import type { Rate } from '../../utils/rates'
import { buildFlow, type FlowMetric } from '../../utils/flow'
import { useMediaQuery } from '../../composables/useMediaQuery'
import DataCard from '../common/DataCard.vue'
import RouteFlow from './RouteFlow.vue'
import RouteFlowList from './RouteFlowList.vue'

const props = defineProps<{
  connections: Connection[]
  rates: Map<string, Rate>
  inbounds: string[]
  loading: boolean
}>()

const metric = shallowRef<FlowMetric>('rate')
const narrow = useMediaQuery('(max-width: 768px)')
const graph = computed(() => buildFlow(props.connections, props.rates, props.inbounds))
const empty = computed(() => graph.value.listeners.length === 0)

const metrics: { value: FlowMetric; label: string }[] = [
  { value: 'rate', label: 'bytes/s' },
  { value: 'count', label: 'connections' },
]
</script>

<template>
  <DataCard title="Route flow">
    <template #header-actions>
      <div class="metric" role="radiogroup" aria-label="Size bands by">
        <span class="metric-label" aria-hidden="true">by</span>
        <button
          v-for="m in metrics"
          :key="m.value"
          type="button"
          role="radio"
          class="metric-btn"
          :class="{ on: metric === m.value }"
          :aria-checked="metric === m.value"
          @click="metric = m.value"
        >
          {{ m.label }}
        </button>
      </div>
    </template>

    <p v-if="loading && empty" class="empty">Waiting for the first snapshot…</p>
    <p v-else-if="empty" class="empty">No listeners reported yet.</p>
    <RouteFlowList v-else-if="narrow" :graph="graph" :metric="metric" />
    <RouteFlow v-else :graph="graph" :metric="metric" />
  </DataCard>
</template>

<style scoped>
.metric {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.metric-label {
  font-family: var(--font-mono);
  font-size: 0.7rem;
  color: var(--text-muted);
}

.metric-btn {
  min-height: 32px;
  padding: 4px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 0.7rem;
  cursor: pointer;
}

.metric-btn.on {
  border-color: var(--border-accent);
  background: var(--accent-glow);
  color: var(--accent);
}

.empty {
  font-size: 0.85rem;
  color: var(--text-muted);
}

@media (max-width: 768px) {
  .metric-btn {
    min-height: 44px;
  }
}
</style>
