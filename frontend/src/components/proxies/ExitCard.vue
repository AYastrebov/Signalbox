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
  proxy: Proxy
  load: Load | undefined
  testing: boolean
  result?: ManualResult
}>()
const emit = defineEmits<{ test: [] }>()
const settings = useSettingsStore()

const delay = computed(() => delayState(props.proxy, props.result))
const hops = computed(() => (props.proxy.type === 'Relay' && 'all' in props.proxy ? props.proxy.all : []))
const testable = computed(() => props.proxy.type !== 'Reject')
</script>

<template>
  <article :id="`proxy-${proxy.name}`" class="exit">
    <div class="row">
      <RouterLink :to="{ name: 'connections', query: { exit: proxy.name } }" class="name touch-target" :title="`Connections leaving through ${proxy.name}`">
        {{ proxy.name }}
      </RouterLink>
      <ProtocolBadge :type="proxy.type" />
      <span v-if="proxy.udp" class="udp">UDP</span>
    </div>
    <p v-if="hops.length" class="hops" :title="hops.join(' → ')">
      <template v-for="(h, i) in hops" :key="h + i"><span v-if="i" aria-hidden="true"> → </span>{{ h }}</template>
    </p>
    <div class="row stats">
      <DelayBadge v-if="testable" :state="delay" :testing="testing" />
      <DelaySparkline v-if="testable" :history="proxy.history" />
      <span class="live">{{ load ? `${formatRate(load.rate, settings.byteUnits)} · ${load.count} open` : 'idle' }}</span>
    </div>
    <button v-if="testable" type="button" class="test" :disabled="testing" :aria-label="`Test latency of ${proxy.name}`" @click="emit('test')">
      Test
    </button>
  </article>
</template>

<style scoped>
.exit {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px 16px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  scroll-margin-top: 90px;
}

.exit:target {
  border-color: var(--border-accent);
}

.row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding-right: 56px;
}

.stats {
  padding-right: 0;
  flex-wrap: wrap;
}

.name {
  font-family: var(--font-mono);
  font-size: 0.86rem;
  font-weight: 600;
  color: var(--text-primary);
  text-decoration: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.name:hover {
  color: var(--accent);
  text-decoration: underline;
}

.udp {
  font-size: 0.64rem;
  color: var(--text-muted);
}

.hops {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.live {
  margin-left: auto;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--text-muted);
}

.test {
  position: absolute;
  top: 10px;
  right: 10px;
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
  background: var(--bg-hover);
  color: var(--text-primary);
}

.test:disabled {
  opacity: 0.5;
  cursor: wait;
}

@media (max-width: 600px) {
  .test {
    min-height: 44px;
    min-width: 52px;
    top: 6px;
    right: 6px;
  }

  .row {
    padding-right: 64px;
  }
}
</style>
