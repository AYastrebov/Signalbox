<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { GroupProxy, Proxy } from '../../types/api'
import type { ManualResult } from '../../composables/useProxies'
import type { Load } from '../../utils/proxyLoad'
import { useSettingsStore } from '../../stores/settings'
import { formatRate } from '../../utils/format'
import MemberRow from './MemberRow.vue'

const props = defineProps<{
  group: GroupProxy
  proxies: Record<string, Proxy>
  load: Load | undefined
  memberLoads: Map<string, Load>
  testing: ReadonlySet<string>
  results: ReadonlyMap<string, ManualResult>
  error?: string
  /** A selector switch is in flight. */
  switching?: boolean
}>()

const emit = defineEmits<{ select: [member: string]; test: [member: string]; testGroup: [] }>()
const settings = useSettingsStore()
const { t } = useI18n()

// Group types and health states are shoes values; the labels are ours.
// Anything shoes adds later shows as it comes.
const typeLabel = computed(() => {
  switch (props.group.type) {
    case 'Selector':
      return t('proxies.group.type.selector')
    case 'URLTest':
      return t('proxies.group.type.urlTest')
    case 'LoadBalance':
      return t('proxies.group.type.loadBalance')
    default:
      return props.group.type
  }
})
const healthText = computed(() => {
  switch (props.group.health) {
    case 'healthy':
      return t('proxies.group.health.healthy')
    case 'dead':
      return t('proxies.group.health.dead')
    case 'stale':
      return t('proxies.group.health.stale')
    case 'unprobed':
      return t('proxies.group.health.unprobed')
    default:
      return props.group.health
  }
})
/** The config key the selector note links to; it's never translated. */
const CACHE_KEY = 'cache_file_path'

const selector = computed(() => props.group.type === 'Selector')
const urlTest = computed(() => props.group.type === 'URLTest')
const total = computed(() => props.load?.rate ?? 0)
const share = (m: string) => {
  const l = props.memberLoads.get(m)
  if (!l || total.value <= 0) return l && l.count > 0 && total.value <= 0 ? 0.02 : 0
  return l.rate / total.value
}
const udpDiffers = computed(() => urlTest.value && props.group.udpNow && props.group.udpNow !== props.group.now)
</script>

<template>
  <article :id="`proxy-${group.name}`" class="group" :aria-labelledby="`group-${group.name}-title`">
    <header class="head">
      <div class="title-row">
        <h3 :id="`group-${group.name}-title`" class="title">
          <RouterLink :to="{ name: 'connections', query: { group: group.name } }" class="title-link touch-target" :title="t('proxies.group.connectionsTitle', { name: group.name })">
            {{ group.name }}
          </RouterLink>
        </h3>
        <span class="badge">{{ typeLabel }}</span>
        <span v-if="group.udp" class="badge muted">UDP</span>
        <span v-if="urlTest && group.health" class="health" :class="group.health">
          <span class="shape" aria-hidden="true" />{{ healthText }}
        </span>
      </div>
      <div class="actions">
        <span class="live">{{ load ? t('proxies.live.open', { rate: formatRate(load.rate, settings.byteUnits), n: load.count }, load.count) : t('proxies.live.idle') }}</span>
        <button type="button" class="ui-btn" :disabled="testing.has(group.name)" @click="emit('testGroup')">
          {{ testing.has(group.name) ? t('proxies.group.testing') : t('proxies.group.test') }}
        </button>
      </div>
    </header>

    <p v-if="selector" class="note">
      <i18n-t keypath="proxies.group.selectorNote" scope="global">
        <template #link><a class="touch-target" href="https://shoes-rs.github.io/routing/clash-controller/" target="_blank" rel="noopener">{{ CACHE_KEY }}</a></template>
      </i18n-t>
    </p>
    <p v-else-if="urlTest" class="note">
      <i18n-t v-if="group.testUrl" keypath="proxies.group.urlTestNoteUrl" scope="global">
        <template #url><code>{{ group.testUrl }}</code></template>
      </i18n-t>
      <template v-else>{{ t('proxies.group.urlTestNote') }}</template>
      <template v-if="udpDiffers">
        {{ ' ' }}
        <i18n-t keypath="proxies.group.udpNote" scope="global">
          <template #name><strong>{{ group.udpNow }}</strong></template>
        </i18n-t>
      </template>
    </p>
    <p v-else class="note">{{ t('proxies.group.balanceNote') }}</p>

    <p v-if="error" class="error" role="alert">{{ error }}</p>

    <ul class="members">
      <MemberRow
        v-for="m in group.all"
        :key="m"
        :name="m"
        :proxy="proxies[m]"
        :current="group.now === m"
        :selectable="selector"
        :load="memberLoads.get(m)"
        :share="share(m)"
        :testing="testing.has(m)"
        :result="results.get(m)"
        :tag="udpDiffers && group.udpNow === m ? 'UDP' : undefined"
        :busy="switching"
        @select="emit('select', m)"
        @test="emit('test', m)"
      />
    </ul>
  </article>
</template>

<style scoped>
.group {
  --btn-bg: var(--bg-elevated);
  padding: 18px 20px 12px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow-card);
  scroll-margin-top: 90px;
}

.group:target {
  border-color: var(--border-accent);
}

.head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 10px 16px;
}

.title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.title {
  font-family: var(--font-mono);
  font-size: 0.95rem;
  font-weight: 600;
  margin: 0;
  overflow-wrap: anywhere;
}

.title-link {
  color: var(--text-primary);
  text-decoration: none;
}

.title-link:hover {
  color: var(--accent);
  text-decoration: underline;
}

.badge {
  padding: 1px 8px;
  border-radius: 999px;
  border: 1px solid var(--border-accent);
  font-size: 0.68rem;
  color: var(--accent);
}

.badge.muted {
  border-color: var(--border);
  color: var(--text-secondary);
}

.health {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 0.74rem;
  font-weight: 500;
}

.shape {
  width: 8px;
  height: 8px;
}

/* Text plus shape: circle healthy, ring stale, cross dead, dashed unprobed. */
.health.healthy {
  color: var(--online);
}

.health.healthy .shape {
  border-radius: 50%;
  background: currentColor;
}

.health.stale {
  color: var(--warning);
}

.health.stale .shape {
  border-radius: 50%;
  border: 2px solid currentColor;
}

.health.dead {
  color: var(--danger);
}

.health.dead .shape {
  background:
    linear-gradient(45deg, transparent 40%, currentColor 40% 60%, transparent 60%),
    linear-gradient(-45deg, transparent 40%, currentColor 40% 60%, transparent 60%);
}

.health.unprobed {
  color: var(--text-muted);
}

.health.unprobed .shape {
  border-radius: 50%;
  border: 1px dashed currentColor;
}

.actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.live {
  font-family: var(--font-mono);
  font-size: 0.74rem;
  color: var(--text-muted);
}

.note {
  margin: 8px 0 10px;
  font-size: 0.76rem;
  color: var(--text-muted);
}

.note code {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  overflow-wrap: anywhere;
}

.note a {
  color: var(--accent);
  font-family: var(--font-mono);
}

.error {
  margin: 0 0 8px;
  font-size: 0.78rem;
  color: var(--danger);
}

.members {
  list-style: none;
  padding: 0;
  margin: 0;
}

@media (max-width: 600px) {
  .group {
    padding: 14px 14px 8px;
  }
}
</style>
