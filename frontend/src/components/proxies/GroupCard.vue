<script setup lang="ts">
import { computed } from 'vue'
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

const TYPE_LABEL: Record<string, string> = { Selector: 'Selector', URLTest: 'URL test', LoadBalance: 'Load balance' }
const HEALTH_TEXT: Record<string, string> = {
  healthy: 'Healthy',
  dead: 'Dead',
  stale: 'Stale',
  unprobed: 'Not probed yet',
}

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
          <RouterLink :to="{ name: 'connections', query: { group: group.name } }" class="title-link touch-target" :title="`Connections through ${group.name}`">
            {{ group.name }}
          </RouterLink>
        </h3>
        <span class="badge">{{ TYPE_LABEL[group.type] ?? group.type }}</span>
        <span v-if="group.udp" class="badge muted">UDP</span>
        <span v-if="urlTest && group.health" class="health" :class="group.health">
          <span class="shape" aria-hidden="true" />{{ HEALTH_TEXT[group.health] ?? group.health }}
        </span>
      </div>
      <div class="actions">
        <span class="live">{{ load ? `${formatRate(load.rate, settings.byteUnits)} · ${load.count} open` : 'idle' }}</span>
        <button type="button" class="btn" :disabled="testing.has(group.name)" @click="emit('testGroup')">
          {{ testing.has(group.name) ? 'Testing…' : 'Test group' }}
        </button>
      </div>
    </header>

    <p v-if="selector" class="note">
      Switching affects new connections only. It survives a restart only when shoes has a
      <a href="https://shoes-rs.github.io/routing/clash-controller/" target="_blank" rel="noopener">cache_file_path</a>.
    </p>
    <p v-else-if="urlTest" class="note">
      Picks the fastest healthy member automatically<template v-if="group.testUrl">, testing <code>{{ group.testUrl }}</code></template>.
      <template v-if="udpDiffers"> UDP currently uses <strong>{{ group.udpNow }}</strong>.</template>
    </p>
    <p v-else class="note">Spreads new connections across its members in turn.</p>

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

.btn {
  min-height: 36px;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: var(--font-display);
  font-size: 0.78rem;
  cursor: pointer;
}

.btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.btn:disabled {
  opacity: 0.6;
  cursor: wait;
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

  .btn {
    min-height: 44px;
  }
}
</style>
