<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Connection } from '../../types/api'
import type { Rate } from '../../utils/rates'
import { topDestinations, type Destination } from '../../utils/flow'
import { useSettingsStore } from '../../stores/settings'
import { formatNumber, formatRate } from '../../utils/format'
import DataCard from '../common/DataCard.vue'

// The busiest destinations right now (raw host, not grouped by domain).
const props = defineProps<{ connections: Connection[]; rates: Map<string, Rate> }>()
const { t } = useI18n()
const settings = useSettingsStore()

const top = computed(() => topDestinations(props.connections, props.rates, 8))
function way(d: Destination): string {
  if (d.exit === 'DIRECT') return d.others ? t('dashboard.top.directMore', { n: d.others }, d.others) : t('dashboard.top.direct')
  const exit = d.exit || '—'
  return d.others ? t('dashboard.top.viaMore', { exit, n: d.others }, d.others) : t('dashboard.top.via', { exit })
}
const max = computed(() => Math.max(...top.value.map((d) => d.rate), 0))
</script>

<template>
  <DataCard :title="t('dashboard.top.title')">
    <p v-if="top.length === 0" class="empty">{{ t('dashboard.top.empty') }}</p>
    <ol v-else class="list">
      <li v-for="d in top" :key="d.host">
        <RouterLink :to="{ name: 'connections', query: { q: d.host } }" class="row">
          <span class="head">
            <span class="host" :title="d.host">{{ d.host }}</span>
            <span class="rate">{{ formatRate(d.rate, settings.byteUnits) }}</span>
          </span>
          <span class="meta">
            <span class="exit">{{ way(d) }}</span>
            <span class="count">{{ t('dashboard.flow.conn', { n: formatNumber(d.count) }) }}</span>
          </span>
          <span class="bar" aria-hidden="true">
            <span class="fill" :style="{ width: max > 0 ? `${Math.max(2, (d.rate / max) * 100)}%` : '2%' }" />
          </span>
        </RouterLink>
      </li>
    </ol>
  </DataCard>
</template>

<style scoped>
.empty {
  font-size: 0.85rem;
  color: var(--text-muted);
}

.list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.row {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-height: 44px;
  padding: 6px 0;
  color: inherit;
  text-decoration: none;
}

.row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 4px;
}

.head,
.meta {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}

.host {
  font-family: var(--font-mono);
  font-size: 0.82rem;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row:hover .host {
  color: var(--accent);
}

.rate {
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: 0.8rem;
  color: var(--accent);
}

.meta {
  font-family: var(--font-mono);
  font-size: 0.7rem;
  color: var(--text-muted);
}

.bar {
  height: 3px;
  border-radius: 2px;
  background: var(--border);
  overflow: hidden;
}

.fill {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.6s ease;
}

@media (prefers-reduced-motion: reduce) {
  .fill {
    transition: none;
  }
}
</style>
