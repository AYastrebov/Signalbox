<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Connection } from '../../types/api'
import type { Rate } from '../../utils/rates'
import { buildFlow, type FlowMetric, type FlowRelay } from '../../utils/flow'
import { useMediaQuery } from '../../composables/useMediaQuery'
import DataCard from '../common/DataCard.vue'
import RouteFlow from './RouteFlow.vue'
import RouteFlowList from './RouteFlowList.vue'

const props = defineProps<{
  connections: Connection[]
  rates: Map<string, Rate>
  inbounds: string[]
  /** Chain members (Relay nodes) from /proxies; none when the page has no list. */
  relays?: FlowRelay[]
  loading: boolean
  /** shoes runs no listener, and the Listeners page can add one. */
  noListeners?: boolean
}>()

const { t } = useI18n()
const metric = shallowRef<FlowMetric>('rate')
// The diagram's nodes sit 22 viewBox units apart and shrink with the card, so
// no hit area there can be 44 px without overlapping its neighbour. Touch
// screens of any width get the ranked lists, whose rows are 48 px. So do windows where the card,
// beside the sidebar, would shrink the diagram's labels under 10 px.
const narrow = useMediaQuery('(max-width: 1024px), (pointer: coarse)')
const graph = computed(() => buildFlow(props.connections, props.rates, props.inbounds, props.relays))
const empty = computed(() => graph.value.listeners.length === 0)

const metrics = computed<{ value: FlowMetric; label: string }[]>(() => [
  { value: 'rate', label: t('dashboard.flow.metricRate') },
  { value: 'count', label: t('dashboard.flow.metricCount') },
])
</script>

<template>
  <DataCard :title="t('dashboard.flow.title')">
    <template #header-actions>
      <div class="metric" role="group" :aria-label="t('dashboard.flow.metricGroup')">
        <span class="metric-label" aria-hidden="true">{{ t('dashboard.flow.metricBy') }}</span>
        <button
          v-for="m in metrics"
          :key="m.value"
          type="button"
          class="metric-btn"
          :class="{ on: metric === m.value }"
          :aria-pressed="metric === m.value"
          @click="metric = m.value"
        >
          {{ m.label }}
        </button>
      </div>
    </template>

    <p v-if="loading && empty" class="empty">{{ t('dashboard.flow.waiting') }}</p>
    <div v-else-if="empty && noListeners" class="start" data-test="no-listeners">
      <p class="empty">{{ t('dashboard.flow.noListeners') }}</p>
      <RouterLink :to="{ name: 'listeners' }" class="ui-btn ui-btn--tinted">{{ t('dashboard.flow.openListeners') }}</RouterLink>
    </div>
    <p v-else-if="empty" class="empty">{{ t('dashboard.flow.empty') }}</p>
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

.start {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 16px;
}

@media (max-width: 768px), (pointer: coarse) {
  .metric-btn {
    min-height: 44px;
  }
}
</style>
