<script setup lang="ts">
import { computed, nextTick, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import type { GroupProxy, Proxy } from '../types/api'
import { isGroup, isRelay } from '../types/api'
import { useProxies } from '../composables/useProxies'
import { useConnections } from '../composables/streams'
import { useConnectionRates } from '../composables/useConnectionRates'
import { useSettingsStore } from '../stores/settings'
import { loadByProxy, memberLoad } from '../utils/proxyLoad'
import GroupCard from '../components/proxies/GroupCard.vue'
import ExitCard from '../components/proxies/ExitCard.vue'

const { t } = useI18n()
const { proxies, error, testing, results, groupErrors, switching, select, test, testGroup } = useProxies()
const { state: frame } = useConnections()
const rates = useConnectionRates(frame)
const settings = useSettingsStore()
const route = useRoute()

const BUILT_INS = new Set(['DIRECT', 'REJECT'])
const showBuiltIns = shallowRef(false)

const all = computed<Proxy[]>(() => Object.values(proxies.value ?? {}))
const groups = computed(() => all.value.filter(isGroup))
// A group's multi-hop member is a Relay node (shoes 0.3.7): listed apart, with its hops.
const chains = computed(() => all.value.filter(isRelay))
const exits = computed(() => all.value.filter((p) => !isGroup(p) && !isRelay(p) && !BUILT_INS.has(p.name)))
const builtIns = computed(() => all.value.filter((p) => BUILT_INS.has(p.name)))

const open = computed(() => frame.value?.connections ?? [])
const loads = computed(() => loadByProxy(open.value, rates.value))
const memberLoads = computed(() => {
  const out = new Map<string, ReturnType<typeof memberLoad>>()
  for (const g of groups.value) out.set(g.name, memberLoad(open.value, rates.value, g.name))
  return out
})

/**
 * The URL a test from this group's card uses: a URL-test group's own test
 * URL, otherwise the configured one. Exits outside a card always use the
 * configured URL, even when some URL-test group also contains them.
 */
function urlOf(g: GroupProxy): string {
  return g.type === 'URLTest' && g.testUrl ? g.testUrl : settings.probeUrl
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
      <h1 class="page-title">{{ t('proxies.title') }}</h1>
      <p class="page-subtitle">{{ t('proxies.subtitle') }}</p>
    </header>

    <div v-if="error" class="error-banner" role="alert">{{ error }}</div>
    <p v-if="!proxies && !error" class="empty">{{ t('proxies.loading') }}</p>

    <template v-if="proxies">
      <section v-if="groups.length" class="section" aria-labelledby="groups-title">
        <h2 id="groups-title" class="section-title">{{ t('proxies.groups') }}</h2>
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
            :switching="switching.has(g.name)"
            @select="(m) => select(g.name, m)"
            @test="(m) => test(m, urlOf(g))"
            @test-group="testGroup(g.name, urlOf(g))"
          />
        </div>
      </section>

      <section v-if="chains.length" class="section" aria-labelledby="chains-title">
        <h2 id="chains-title" class="section-title">{{ t('proxies.chains') }}</h2>
        <p class="section-note">{{ t('proxies.chainsNote') }}</p>
        <div class="exits">
          <ExitCard
            v-for="p in chains"
            :key="p.name"
            :proxy="p"
            :load="undefined"
            :testing="testing.has(p.name)"
            :result="results.get(p.name)"
            @test="test(p.name, settings.probeUrl)"
          />
        </div>
      </section>

      <section class="section" aria-labelledby="exits-title">
        <div class="section-head">
          <h2 id="exits-title" class="section-title">{{ t('proxies.exits') }}</h2>
          <button type="button" class="ui-btn" :aria-pressed="showBuiltIns" @click="showBuiltIns = !showBuiltIns">
            {{ showBuiltIns ? t('proxies.hideBuiltIns') : t('proxies.showBuiltIns') }}
          </button>
        </div>
        <p v-if="exits.length === 0 && !showBuiltIns" class="empty">{{ t('proxies.noExits') }}</p>
        <div class="exits">
          <ExitCard
            v-for="p in showBuiltIns ? [...exits, ...builtIns] : exits"
            :key="p.name"
            :proxy="p"
            :load="loads.get(p.name)"
            :testing="testing.has(p.name)"
            :result="results.get(p.name)"
            @test="test(p.name, settings.probeUrl)"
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

.empty {
  color: var(--text-muted);
  font-size: 0.85rem;
}

.section-note {
  max-width: 70ch;
  margin: -4px 0 12px;
  color: var(--text-muted);
  font-size: 0.8rem;
}
</style>
