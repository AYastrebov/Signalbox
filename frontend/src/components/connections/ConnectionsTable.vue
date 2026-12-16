<script setup lang="ts">
import { computed } from 'vue'
import type { Connection } from '../../types/api'
import type { Rate } from '../../utils/rates'
import type { SortKey, SortDir } from '../../composables/useConnectionFilter'
import { useSettingsStore } from '../../stores/settings'
import { formatBytes, formatRate, formatSince } from '../../utils/format'
import { destinationLabel, sourceLabel } from '../../utils/connections'
import { useI18n } from 'vue-i18n'
import VirtualList from '../common/VirtualList.vue'
import RouteBreadcrumbs from './RouteBreadcrumbs.vue'

const props = defineProps<{
  connections: Connection[]
  rates: Map<string, Rate>
  closing: ReadonlySet<string>
  latestGeneration: number
  now: number
  sort: SortKey
  dir: SortDir
  selectedId: string | null
}>()

const emit = defineEmits<{
  sort: [key: SortKey]
  select: [id: string]
}>()

const { t } = useI18n()
const settings = useSettingsStore()

const ROW_HEIGHT = 48

const columns = computed<{ key: SortKey; label: string; cls: string; num?: boolean; aria?: string }[]>(() => [
  { key: 'dest', label: t('connections.table.columns.dest'), cls: 'c-dest' },
  { key: 'inbound', label: t('connections.table.columns.inbound'), cls: 'c-inbound' },
  { key: 'route', label: t('connections.table.columns.route'), cls: 'c-route' },
  { key: 'down', label: t('connections.table.columns.down'), cls: 'c-num', num: true, aria: t('connections.table.columns.downAria') },
  { key: 'up', label: t('connections.table.columns.up'), cls: 'c-num', num: true, aria: t('connections.table.columns.upAria') },
  {
    key: 'downTotal',
    label: t('connections.table.columns.total'),
    cls: 'c-total',
    num: true,
    aria: t('connections.table.columns.totalAria'),
  },
  { key: 'age', label: t('connections.table.columns.age'), cls: 'c-age', num: true },
])

function ariaSort(key: SortKey) {
  if (props.sort !== key) return 'none'
  return props.dir === 'asc' ? 'ascending' : 'descending'
}

function rate(c: Connection, dir: 'up' | 'down') {
  const r = props.rates.get(c.id)
  const v = dir === 'up' ? r?.upRate : r?.downRate
  return v == null ? '—' : formatRate(v, settings.byteUnits)
}

function onKey(e: KeyboardEvent, id: string) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    emit('select', id)
  }
}
</script>

<template>
  <div class="cscroll">
  <div class="ctable" role="table" :aria-label="t('connections.table.label')" :aria-rowcount="connections.length + 1">
    <div class="crow chead" role="row">
      <div
        v-for="col in columns"
        :key="col.key"
        role="columnheader"
        :class="[col.cls, { num: col.num }]"
        :aria-sort="ariaSort(col.key)"
      >
        <button type="button" class="sort-btn" :aria-label="col.aria" @click="emit('sort', col.key)">
          {{ col.label }}
          <span class="sort-mark" aria-hidden="true">{{ sort === col.key ? (dir === 'asc' ? '▲' : '▼') : '' }}</span>
        </button>
      </div>
    </div>

    <VirtualList :items="connections" :item-height="ROW_HEIGHT" :item-key="(c) => c.id" role="rowgroup">
      <template #default="{ item: c, index }">
        <div
          class="crow cbody"
          role="row"
          tabindex="0"
          :aria-rowindex="index + 2"
          :aria-selected="selectedId === c.id"
          :class="{ closing: closing.has(c.id), selected: selectedId === c.id }"
          @click="emit('select', c.id)"
          @keydown="onKey($event, c.id)"
        >
          <div role="cell" class="c-dest">
            <span class="dest-line">
            <span class="dest" :title="destinationLabel(c)">{{ destinationLabel(c) }}</span>
            <span v-if="c.metadata.network === 'udp'" class="tag">{{ c.metadata.network }}</span>
            <span v-if="c.metadata.sniffProtocol" class="tag" data-test="sniff" :title="t('connections.sniffed.title')">{{ c.metadata.sniffProtocol }}</span>
            <span
              v-if="c.shoesGeneration < latestGeneration"
              class="tag muted"
              :title="t('connections.preReload.title')"
              :aria-label="t('connections.preReload.label')"
            >↺</span>
            </span>
            <span class="source mono muted-text" :title="c.user ? t('connections.table.sourceUserTitle', { name: c.user.name, addr: sourceLabel(c) }) : t('connections.table.sourceTitle', { addr: sourceLabel(c) })">
              <template v-if="c.user"><span class="user" data-test="conn-user">{{ c.user.name }}</span> · {{ sourceLabel(c) }}</template>
              <template v-else>{{ t('connections.table.from', { addr: sourceLabel(c) }) }}</template>
            </span>
          </div>
          <div role="cell" class="c-inbound">
            <span class="inbound mono" :title="c.metadata.inboundName">{{ c.metadata.inboundName }}</span>
            <span class="proto muted-text">{{ c.metadata.type }}</span>
          </div>
          <div role="cell" class="c-route"><RouteBreadcrumbs :connection="c" stacked /></div>
          <div role="cell" class="c-num mono down">{{ rate(c, 'down') }}</div>
          <div role="cell" class="c-num mono up">{{ rate(c, 'up') }}</div>
          <div role="cell" class="c-total mono num">
            <span class="down">↓ {{ formatBytes(c.download, settings.byteUnits) }}</span>
            <span class="up">↑ {{ formatBytes(c.upload, settings.byteUnits) }}</span>
          </div>
          <div role="cell" class="c-age mono num muted-text">{{ formatSince(c.start, now, 'relative') }}</div>
        </div>
      </template>
    </VirtualList>
  </div>
  </div>
</template>

<style scoped>
.cscroll {
  /* Fallback for in-between widths: the table scrolls, the page doesn't. */
  overflow-x: auto;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow-card);
}

.ctable {
  --cols: minmax(180px, 2.25fr) minmax(110px, 1fr) minmax(150px, 2.1fr) 84px 84px 96px 84px;
  min-width: 880px;
}

.crow {
  display: grid;
  grid-template-columns: var(--cols);
  align-items: center;
  column-gap: 10px;
  padding: 0 14px;
}

.crow > div {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.chead {
  height: 40px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-elevated);
}

.sort-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 0;
  border: none;
  background: none;
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 0.68rem;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  cursor: pointer;
}

.sort-btn:hover {
  color: var(--text-primary);
}

[aria-sort='ascending'] .sort-btn,
[aria-sort='descending'] .sort-btn {
  color: var(--accent);
}

.sort-mark {
  font-size: 0.55rem;
  min-width: 8px;
}

.num {
  text-align: right;
}

.chead .num .sort-btn {
  margin-left: auto;
  display: flex;
}

.cbody {
  height: 48px;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
  font-size: 0.82rem;
  color: var(--text-primary);
  transition: background 0.15s, opacity 0.3s;
}

.cbody:hover,
.cbody:focus-visible {
  background: var(--bg-hover);
  outline: none;
}

.cbody:focus-visible {
  box-shadow: inset 2px 0 0 var(--accent);
}

.cbody.selected {
  background: var(--accent-glow);
}

.cbody.closing {
  opacity: 0.4;
  text-decoration: line-through;
  text-decoration-color: var(--text-muted);
}

.c-dest {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
}

.dest-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.source {
  font-size: 0.68rem;
  overflow: hidden;
  text-overflow: ellipsis;
}

.user {
  font-family: var(--font-display);
  font-size: 0.76rem;
  color: var(--text-primary);
}

.dest {
  font-family: var(--font-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  flex: 0 1 auto;
}

.tag {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--border-accent);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 0.65rem;
}

.tag.muted {
  border-color: var(--border);
  color: var(--text-muted);
}

/* The name over its protocol, and down over up, so neither is cut at the column's width. */
.c-inbound,
.cbody .c-total {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
}

.inbound {
  overflow: hidden;
  text-overflow: ellipsis;
}

.proto {
  font-size: 0.7rem;
}

.c-num {
  text-align: right;
}

.mono {
  font-family: var(--font-mono);
  font-size: 0.76rem;
}

.muted-text {
  color: var(--text-muted);
}

/* Hover, focus and selection fills sit off the surface, where muted text drops
   below 4.5:1 (DESIGN.md → Moss Grey); lift it a step in those states. */
.cbody:is(:hover, :focus-visible, .selected) :is(.muted-text, .tag.muted) {
  color: var(--text-secondary);
}

.down {
  color: var(--accent);
}

.up {
  color: var(--warning);
}

@media (max-width: 1024px) {
  /* Totals move to the drawer. */
  .ctable {
    --cols: minmax(150px, 2fr) minmax(100px, 1fr) minmax(130px, 2fr) 80px 80px 84px;
    min-width: 660px;
  }

  .chead .c-total,
  .cbody .c-total {
    display: none;
  }
}

@media (max-width: 768px), (pointer: coarse) {
  .sort-btn {
    min-height: 44px;
    min-width: 44px;
  }

  .chead {
    height: auto;
  }
}
</style>
