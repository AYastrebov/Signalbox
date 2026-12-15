<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Proxy } from '../../types/api'
import { isRelay } from '../../types/api'
import type { ManualResult } from '../../composables/useProxies'
import type { Load } from '../../utils/proxyLoad'
import { delayState } from '../../utils/delay'
import { useSettingsStore } from '../../stores/settings'
import { formatRate } from '../../utils/format'
import DelayBadge from './DelayBadge.vue'
import DelaySparkline from './DelaySparkline.vue'
import ProtocolBadge from './ProtocolBadge.vue'

const props = withDefaults(
  defineProps<{
    proxy: Proxy
    load: Load | undefined
    testing: boolean
    result?: ManualResult
    /** Shown in place of the proxy's name (the card keeps the name as its id). */
    label?: string | null
    /** Off for a default route's name: Connections lists those together, as This server. */
    linked?: boolean
  }>(),
  { result: undefined, label: null, linked: true },
)
const emit = defineEmits<{ test: [] }>()
const { t } = useI18n()
const settings = useSettingsStore()

const delay = computed(() => delayState(props.proxy, props.result))
// A Relay (a group's multi-hop member) lists its hops. Connections name the hops, never
// the Relay, so it has no connections link and no live load of its own.
const relay = computed(() => isRelay(props.proxy))
const hops = computed(() => (isRelay(props.proxy) ? props.proxy.all : []))
const testable = computed(() => props.proxy.type !== 'Reject')
</script>

<template>
  <article :id="`proxy-${proxy.name}`" class="exit">
    <div class="row">
      <span v-if="relay || !linked" class="name"><span class="name-text" :title="proxy.name">{{ label ?? proxy.name }}</span></span>
      <RouterLink v-else :to="{ name: 'connections', query: { exit: proxy.name } }" class="name touch-target" :title="t('proxies.exit.connectionsTitle', { name: label ?? proxy.name })">
        <span class="name-text">{{ label ?? proxy.name }}</span>
      </RouterLink>
      <ProtocolBadge :type="proxy.type" />
      <span v-if="proxy.udp" class="udp">UDP</span>
    </div>
    <slot />
    <p v-if="hops.length" class="hops" :title="hops.join(' → ')" data-test="relay-hops">
      <span class="visually-hidden">{{ `${t('proxies.chain.hops')} ` }}</span>
      <template v-for="(h, i) in hops" :key="h + i"><span v-if="i" aria-hidden="true"> → </span>{{ h }}</template>
    </p>
    <div class="row stats">
      <DelayBadge v-if="testable" :state="delay" :testing="testing" />
      <DelaySparkline v-if="testable" :history="proxy.history" />
      <span v-if="!relay" class="live">{{ load ? t('proxies.live.open', { rate: formatRate(load.rate, settings.byteUnits), n: load.count }, load.count) : t('proxies.live.idle') }}</span>
    </div>
    <button v-if="testable" type="button" class="ui-btn ui-btn--small test" :disabled="testing" :aria-label="t('proxies.member.testLabel', { name: proxy.name })" @click="emit('test')">
      {{ t('proxies.member.test') }}
    </button>
  </article>
</template>

<style scoped>
.exit {
  --btn-bg: var(--bg-elevated);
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
  /* Shrinks so long names truncate, but doesn't clip: the .touch-target hit
     area hangs outside it. The ellipsis lives on the inner span. */
  display: flex;
  min-width: 0;
  font-family: var(--font-mono);
  font-size: 0.86rem;
  font-weight: 600;
  color: var(--text-primary);
  text-decoration: none;
}

.name-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

a.name:hover {
  color: var(--accent);
  text-decoration: underline;
}

.udp {
  font-size: 0.65rem;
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

/* Looks: .ui-btn--small; this rule only places it. */
.test {
  position: absolute;
  top: 10px;
  right: 10px;
}

.test:disabled {
  cursor: wait;
}

@media (max-width: 600px) {
  .test {
    min-width: 52px;
    top: 6px;
    right: 6px;
  }

  .row {
    padding-right: 64px;
  }
}
</style>
