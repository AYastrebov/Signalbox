<script setup lang="ts">
import { computed, nextTick, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import type { GroupProxy, Proxy } from '../types/api'
import { isGroup } from '../types/api'
import { useProxies } from '../composables/useProxies'
import { useConnections } from '../composables/streams'
import { useConnectionRates } from '../composables/useConnectionRates'
import { useSettingsStore } from '../stores/settings'
import { loadByProxy, memberLoad } from '../utils/proxyLoad'
import GroupCard from '../components/proxies/GroupCard.vue'
import ExitCard from '../components/proxies/ExitCard.vue'

const { proxies, error, testing, results, groupErrors, select, test, testGroup } = useProxies()
const { state: frame } = useConnections()
const rates = useConnectionRates(frame)
const settings = useSettingsStore()
const route = useRoute()

const BUILT_INS = new Set(['DIRECT', 'REJECT'])
const showBuiltIns = shallowRef(false)

const all = computed<Proxy[]>(() => Object.values(proxies.value ?? {}))
const groups = computed(() => all.value.filter(isGroup))
const exits = computed(() => all.value.filter((p) => !isGroup(p) && !BUILT_INS.has(p.name)))
const builtIns = computed(() => all.value.filter((p) => BUILT_INS.has(p.name)))

const open = computed(() => frame.value?.connections ?? [])
const loads = computed(() => loadByProxy(open.value, rates.value))
const memberLoads = computed(() => {
  const out = new Map<string, ReturnType<typeof memberLoad>>()
  for (const g of groups.value) out.set(g.name, memberLoad(open.value, rates.value, g.name))
  return out
})

/** A URL-test group probes its own test URL; everything else the configured one. */
function urlFor(name: string): string {
  for (const g of groups.value) {
    if (g.type === 'URLTest' && (g.name === name || g.all.includes(name)) && g.testUrl) return g.testUrl
  }
  return settings.probeUrl
}

function testGroupOf(g: GroupProxy) {
  void testGroup(g.name, g.type === 'URLTest' && g.testUrl ? g.testUrl : settings.probeUrl)
}

// Deep links from Rules: /proxies#proxy-<name>. Wait for the cards, then scroll.
watch(
  [() => route.hash, () => proxies.value !== null],
  async ([hash, ready]) => {
    if (!hash || !ready) return
    const name = decodeURIComponent(hash.replace(/^#proxy-/, ''))
    if (BUILT_INS.has(name)) showBuiltIns.value = true
    await nextTick()
    document.getElementById(`proxy-${name}`)?.scrollIntoView({ block: 'start' })
  },
  { immediate: true },
)
</script>

<template>
  <div class="proxies-view">
    <header class="page-header">
      <h1 class="page-title">Proxies</h1>
      <p class="page-subtitle">Groups and exits, their latency and live traffic</p>
    </header>

    <div v-if="error" class="error-banner" role="alert">{{ error }}</div>
    <p v-if="!proxies && !error" class="empty">Loading…</p>

    <template v-if="proxies">
      <section v-if="groups.length" class="section" aria-labelledby="groups-title">
        <h2 id="groups-title" class="section-title">Groups</h2>
        <div class="groups">
          <GroupCard
            v-for="g in groups"
            :key="g.name"
            :group="g"
            :proxies="proxies"
            :load="loads.get(g.name)"
            :member-loads="memberLoads.get(g.name) ?? new Map()"
            :testing="testing"
            :results="results"
            :error="groupErrors.get(g.name)"
            @select="(m) => select(g.name, m)"
            @test="(m) => test(m, urlFor(m))"
            @test-group="testGroupOf(g)"
          />
        </div>
      </section>

      <section class="section" aria-labelledby="exits-title">
        <div class="section-head">
          <h2 id="exits-title" class="section-title">Exits</h2>
          <button type="button" class="toggle" :aria-pressed="showBuiltIns" @click="showBuiltIns = !showBuiltIns">
            {{ showBuiltIns ? 'Hide' : 'Show' }} built-ins (DIRECT, REJECT)
          </button>
        </div>
        <p v-if="exits.length === 0 && !showBuiltIns" class="empty">No exits besides DIRECT and REJECT.</p>
        <div class="exits">
          <ExitCard
            v-for="p in showBuiltIns ? [...exits, ...builtIns] : exits"
            :key="p.name"
            :proxy="p"
            :load="loads.get(p.name)"
            :testing="testing.has(p.name)"
            :result="results.get(p.name)"
            @test="test(p.name, urlFor(p.name))"
          />
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.section {
  margin-bottom: 28px;
}

.section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}

.section-title {
  margin: 0 0 12px;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted);
}

.section-head .section-title {
  margin: 0;
}

.groups {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.exits {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr));
  gap: 12px;
}

.toggle {
  min-height: 36px;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: var(--font-display);
  font-size: 0.76rem;
  cursor: pointer;
}

.toggle[aria-pressed='true'] {
  border-color: var(--border-accent);
  color: var(--accent);
}

.empty {
  color: var(--text-muted);
  font-size: 0.85rem;
}

@media (max-width: 600px) {
  .toggle {
    min-height: 44px;
  }
}
</style>
