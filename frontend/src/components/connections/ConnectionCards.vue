<script setup lang="ts">
import type { Connection } from '../../types/api'
import type { Rate } from '../../utils/rates'
import { useSettingsStore } from '../../stores/settings'
import { formatRate, formatSince } from '../../utils/format'
import { destinationLabel } from '../../utils/connections'
import { useI18n } from 'vue-i18n'
import VirtualList from '../common/VirtualList.vue'
import RouteBreadcrumbs from './RouteBreadcrumbs.vue'

// Mobile layout: one fixed-height card per connection, virtualized like the table.
const props = defineProps<{
  connections: Connection[]
  rates: Map<string, Rate>
  closing: ReadonlySet<string>
  latestGeneration: number
  now: number
}>()

const emit = defineEmits<{ select: [id: string] }>()
const { t } = useI18n()
const settings = useSettingsStore()

const CARD_HEIGHT = 100

function rate(c: Connection, dir: 'up' | 'down') {
  const r = props.rates.get(c.id)
  const v = dir === 'up' ? r?.upRate : r?.downRate
  return v == null ? '—' : formatRate(v, settings.byteUnits)
}
</script>

<template>
  <VirtualList
    :items="connections"
    :item-height="CARD_HEIGHT"
    :item-key="(c) => c.id"
    height="min(72vh, 720px)"
    role="list"
    item-role="listitem"
    class="cards"
  >
    <template #default="{ item: c }">
      <button
        type="button"
        class="ccard"
        :class="{ closing: closing.has(c.id) }"
        @click="emit('select', c.id)"
      >
        <span class="line top">
          <span class="dest">{{ destinationLabel(c) }}</span>
          <span v-if="c.metadata.network === 'udp'" class="tag">{{ c.metadata.network }}</span>
          <span v-if="c.metadata.sniffProtocol" class="tag" data-test="sniff" :title="t('connections.sniffed.title')">{{ c.metadata.sniffProtocol }}</span>
          <span
            v-if="c.shoesGeneration < latestGeneration"
            class="tag muted"
            :title="t('connections.preReload.title')"
            :aria-label="t('connections.preReload.label')"
          >↺</span>
          <span class="age">{{ formatSince(c.start, now, 'relative') }}</span>
        </span>
        <span class="line"><RouteBreadcrumbs :connection="c" /></span>
        <span class="line bottom">
          <span class="inbound"><template v-if="c.user"><span class="user" data-test="conn-user">{{ c.user.name }}</span> · </template>{{ c.metadata.inboundName }} <span class="proto">{{ c.metadata.type }}</span></span>
          <span class="rates">
            <span class="down" :aria-label="t('connections.cards.download', { rate: rate(c, 'down') })">↓ {{ rate(c, 'down') }}</span>
            <span class="up" :aria-label="t('connections.cards.upload', { rate: rate(c, 'up') })">↑ {{ rate(c, 'up') }}</span>
          </span>
        </span>
      </button>
    </template>
  </VirtualList>
</template>

<style scoped>
.ccard {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 92px;
  padding: 10px 14px;
  text-align: left;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: var(--font-display);
  cursor: pointer;
  transition: opacity 0.3s;
}

.ccard:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.ccard.closing {
  opacity: 0.4;
}

.line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
}

.dest {
  font-family: var(--font-mono);
  font-size: 0.82rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.age {
  margin-left: auto;
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--text-muted);
}

.tag {
  flex-shrink: 0;
  padding: 0 5px;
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

.bottom {
  justify-content: space-between;
  font-size: 0.74rem;
}

.inbound {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
  font-family: var(--font-mono);
  min-width: 0;
}

.user {
  font-family: var(--font-display);
  font-weight: 600;
}

.proto {
  font-family: var(--font-display);
  color: var(--text-muted);
}

.rates {
  display: flex;
  gap: 10px;
  flex-shrink: 0;
  font-family: var(--font-mono);
}

.down {
  color: var(--accent);
}

.up {
  color: var(--warning);
}
</style>
