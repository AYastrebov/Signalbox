<script setup lang="ts">
import { computed } from 'vue'
import type { Proxy } from '../../types/api'
import type { ManualResult } from '../../composables/useProxies'
import type { Load } from '../../utils/proxyLoad'
import { delayState } from '../../utils/delay'
import { useSettingsStore } from '../../stores/settings'
import { formatRate } from '../../utils/format'
import DelayBadge from './DelayBadge.vue'
import DelaySparkline from './DelaySparkline.vue'
import ProtocolBadge from './ProtocolBadge.vue'

const props = defineProps<{
  name: string
  proxy: Proxy | undefined
  /** The group's current choice (Selector `now`, URL-test incumbent). */
  current: boolean
  /** Selector members can be picked; URL-test and load-balance ones can't. */
  selectable: boolean
  load: Load | undefined
  /** This member's share of the group's live traffic, 0–1. */
  share: number
  testing: boolean
  result?: ManualResult
  /** A second marker, e.g. the URL-test group's UDP incumbent. */
  tag?: string
  /** A switch for this group is in flight: picking waits until it settles. */
  busy?: boolean
}>()

const emit = defineEmits<{ select: []; test: [] }>()
const settings = useSettingsStore()

const delay = computed(() => delayState(props.proxy, props.result))
const rate = computed(() => (props.load ? formatRate(props.load.rate, settings.byteUnits) : ''))
</script>

<template>
  <li class="member" :class="{ current, selectable }">
    <component
      :is="selectable ? 'button' : 'div'"
      class="pick"
      :type="selectable ? 'button' : undefined"
      :aria-pressed="selectable ? current : undefined"
      :aria-label="selectable ? `Use ${name}${current ? ' (current)' : ''}` : undefined"
      :disabled="selectable && busy ? true : undefined"
      @click="selectable && !current && !busy && emit('select')"
    >
      <span class="mark" aria-hidden="true">{{ current ? '●' : selectable ? '○' : '' }}</span>
      <span class="name" :title="name">{{ name }}</span>
      <span v-if="current" class="now">{{ selectable ? 'selected' : 'active' }}</span>
      <span v-if="tag" class="now muted">{{ tag }}</span>
    </component>
    <span class="meta">
      <ProtocolBadge v-if="proxy" :type="proxy.type" />
      <DelayBadge :state="delay" :testing="testing" />
      <DelaySparkline :history="proxy?.history ?? []" />
    </span>
    <span class="share" :title="load ? `${load.count} open connections` : 'No open connections'">
      <span class="bar" aria-hidden="true"><span class="fill" :style="{ width: `${Math.round(share * 100)}%` }" /></span>
      <span class="rate">{{ load ? `${rate} · ${load.count}` : '—' }}</span>
    </span>
    <button type="button" class="test" :disabled="testing" :aria-label="`Test latency of ${name}`" @click="emit('test')">
      Test
    </button>
  </li>
</template>

<style scoped>
.member {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) auto minmax(90px, 0.8fr) auto;
  align-items: center;
  gap: 12px;
  padding: 4px 0;
  border-top: 1px solid var(--border);
}

.pick {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  min-height: 40px;
  padding: 0 8px;
  margin-left: -8px;
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.82rem;
  text-align: left;
}

button.pick {
  cursor: pointer;
}

button.pick:hover:not(:disabled) {
  background: var(--bg-hover);
}

button.pick:disabled {
  cursor: wait;
  opacity: 0.7;
}

.current .pick {
  color: var(--accent);
  font-weight: 600;
}

.mark {
  width: 12px;
  flex-shrink: 0;
  font-size: 0.7rem;
}

.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.now {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--accent-glow);
  font-family: var(--font-display);
  font-size: 0.66rem;
  font-weight: 500;
  color: var(--accent);
}

.now.muted {
  background: var(--bg-elevated);
  color: var(--text-secondary);
}

.meta {
  display: flex;
  align-items: center;
  gap: 10px;
}

.share {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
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

.rate {
  font-family: var(--font-mono);
  font-size: 0.68rem;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.test {
  min-height: 32px;
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: var(--font-display);
  font-size: 0.74rem;
  cursor: pointer;
}

.test:hover:not(:disabled) {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.test:disabled {
  opacity: 0.5;
  cursor: wait;
}

@media (max-width: 600px) {
  .member {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: 'pick test' 'meta share';
    row-gap: 4px;
    padding: 6px 0;
  }

  .pick {
    grid-area: pick;
    min-height: 44px;
  }

  .test {
    grid-area: test;
    justify-self: end;
    min-height: 44px;
    min-width: 56px;
  }


  .meta {
    grid-area: meta;
  }

  .share {
    grid-area: share;
    width: 110px;
    justify-self: end;
  }
}

@media (prefers-reduced-motion: reduce) {
  .fill {
    transition: none;
  }
}
</style>
