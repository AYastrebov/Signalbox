<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { FlowGraph, FlowMetric, FlowNode } from '../../utils/flow'
import { metricOf, rankNodes } from '../../utils/flow'
import { useSettingsStore } from '../../stores/settings'
import { formatNumber, formatRate } from '../../utils/format'
import { flowLink, hopsText, shortName } from './flowLinks'

// Below 768 px: the flow as three ranked lists with inline bars.
const props = defineProps<{ graph: FlowGraph; metric: FlowMetric }>()
const { t } = useI18n()
const settings = useSettingsStore()

const sections = computed(() =>
  [
    { key: 'listeners', title: t('dashboard.flow.section.listeners'), nodes: rankNodes(props.graph.listeners, props.metric) },
    { key: 'groups', title: t('dashboard.flow.section.groups'), nodes: rankNodes(props.graph.groups, props.metric) },
    { key: 'exits', title: t('dashboard.flow.section.exits'), nodes: rankNodes(props.graph.exits, props.metric) },
  ]
    .filter((s) => s.nodes.length > 0)
    .map((s) => ({ ...s, max: Math.max(...s.nodes.map((n) => metricOf(n, props.metric)), 0) })),
)

function value(n: FlowNode) {
  if (n.idle) return t('dashboard.flow.idle')
  return props.metric === 'rate'
    ? formatRate(n.rate, settings.byteUnits)
    : t('dashboard.flow.conn', { n: formatNumber(n.count) })
}

function width(n: FlowNode, max: number) {
  if (n.idle || max <= 0) return n.count > 0 ? '2%' : '0%'
  return `${Math.max(2, (metricOf(n, props.metric) / max) * 100)}%`
}
</script>

<template>
  <div class="flow-list">
    <section v-for="s in sections" :key="s.key" class="section">
      <h3 class="section-title">{{ s.title }}</h3>
      <ul class="items">
        <li v-for="n in s.nodes" :key="n.id">
          <RouterLink :to="flowLink(n)" class="item" :class="{ idle: n.idle, reject: n.reject }">
            <span class="head">
              <span class="name">{{ shortName(n) }}</span>
              <span v-if="n.protocol" class="protocol">{{ n.protocol }}</span>
              <span v-if="n.hops" class="protocol" data-test="hops">{{ hopsText(n.hops) }}</span>
              <span class="value">{{ value(n) }}</span>
            </span>
            <span class="bar" aria-hidden="true"><span class="fill" :style="{ width: width(n, s.max) }" /></span>
          </RouterLink>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.flow-list {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.section-title {
  margin-bottom: 6px;
  font-family: var(--font-mono);
  font-size: 0.68rem;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted);
}

.items {
  list-style: none;
  padding: 0;
  margin: 0;
}

.item {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 6px;
  min-height: 48px;
  padding: 6px 0;
  text-decoration: none;
  color: inherit;
}

.head {
  display: flex;
  align-items: baseline;
  gap: 8px;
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
}

.protocol {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--text-muted);
}

.value {
  margin-left: auto;
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: 0.8rem;
  color: var(--accent);
}

.bar {
  height: 4px;
  border-radius: 2px;
  background: var(--border);
  overflow: hidden;
}

.fill {
  display: block;
  height: 100%;
  background: var(--accent);
  border-radius: 2px;
  transition: width 0.6s ease;
}

.item.idle .name,
.item.idle .value {
  color: var(--text-muted);
  font-weight: 400;
}

.item.reject .fill {
  background: repeating-linear-gradient(45deg, var(--danger) 0 3px, transparent 3px 6px);
}

.item:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 4px;
}

@media (prefers-reduced-motion: reduce) {
  .fill {
    transition: none;
  }
}
</style>
