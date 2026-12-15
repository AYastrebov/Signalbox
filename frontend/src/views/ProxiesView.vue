<script setup lang="ts">
import { computed, nextTick, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import type { GroupProxy, Proxy, Rule } from '../types/api'
import { isGroup, isRelay } from '../types/api'
import { useApi } from '../composables/useApi'
import { useProxies } from '../composables/useProxies'
import { getAppMode } from '../lib/app-mode'
import { useSessionStore } from '../stores/session'
import { defaultDirects, directRoutes } from '../utils/direct-routes'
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
// A listener without rules leaves through a direct client shoes names `client-N-M`: DIRECT in all
// but name, so it goes with the built-ins and its listeners with the Direct card.
const defaults = computed(() => defaultDirects(proxies.value ?? {}))
const exits = computed(() =>
  all.value.filter((p) => !isGroup(p) && !isRelay(p) && !BUILT_INS.has(p.name) && !defaults.value.has(p.name)),
)
const builtIns = computed(() => all.value.filter((p) => BUILT_INS.has(p.name) || defaults.value.has(p.name)))

// The rules say which listeners go straight out. Read again whenever the set of names changes
// (a config reload); a failed read leaves the Direct card without its list.
const { fetchRules } = useApi()
const rules = shallowRef<Rule[]>([])
const names = computed(() => Object.keys(proxies.value ?? {}).sort().join('\n'))
watch(
  names,
  async (key) => {
    if (!key) return
    try {
      rules.value = await fetchRules()
    } catch {
      // Not fatal: the exits still show.
    }
  },
  { immediate: true },
)
const routes = computed(() => directRoutes(rules.value, defaults.value))
const direct = computed(() => proxies.value?.DIRECT ?? null)
/** DIRECT's load and every default route's: one way out. */
const directLoad = computed(() => {
  let count = 0
  let rate = 0
  for (const name of ['DIRECT', ...defaults.value]) {
    const l = loads.value.get(name)
    if (l) {
      count += l.count
      rate += l.rate
    }
  }
  return count ? { count, rate } : undefined
})
const listJoin = (list: string[]) => list.join(', ')
const exitsPage = computed(() => getAppMode() === 'hub' && useSessionStore().features.includes('forms-exits'))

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
    if (BUILT_INS.has(name) || defaults.value.has(name)) showBuiltIns.value = true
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
          <button type="button" class="ui-btn" :aria-pressed="showBuiltIns" data-test="built-ins" @click="showBuiltIns = !showBuiltIns">
            {{ showBuiltIns ? t('proxies.hideBuiltIns') : t('proxies.showBuiltIns') }}
          </button>
        </div>
        <p class="section-note">{{ t('proxies.exitsNote') }}</p>
        <div class="exits">
          <ExitCard
            v-if="direct && routes.listeners.length"
            :proxy="direct"
            :label="t('proxies.direct.title')"
            :load="directLoad"
            :testing="testing.has('DIRECT')"
            :result="results.get('DIRECT')"
            data-test="direct-card"
            @test="test('DIRECT', settings.probeUrl)"
          >
            <p class="card-note">{{ t('proxies.direct.note') }}</p>
            <p class="card-used" data-test="direct-used">{{ t('proxies.direct.usedBy', { list: listJoin(routes.listeners) }) }}</p>
          </ExitCard>
          <ExitCard
            v-for="p in exits"
            :key="p.name"
            :proxy="p"
            :load="loads.get(p.name)"
            :testing="testing.has(p.name)"
            :result="results.get(p.name)"
            @test="test(p.name, settings.probeUrl)"
          />
          <template v-if="showBuiltIns">
            <ExitCard
              v-for="p in builtIns"
              :key="p.name"
              :proxy="p"
              :linked="!defaults.has(p.name)"
              :load="loads.get(p.name)"
              :testing="testing.has(p.name)"
              :result="results.get(p.name)"
              @test="test(p.name, settings.probeUrl)"
            >
              <p v-if="defaults.has(p.name)" class="card-note" data-test="default-note">
                {{ routes.owners.get(p.name)?.length ? t('proxies.direct.defaultOf', { list: listJoin(routes.owners.get(p.name)!) }) : t('proxies.direct.defaultOfNone') }}
              </p>
            </ExitCard>
          </template>
        </div>
        <div v-if="exits.length === 0" class="empty-state" data-test="no-exits">
          <p>{{ t('proxies.noExits') }}</p>
          <i18n-t v-if="exitsPage" keypath="proxies.noExitsHub" tag="p" scope="global">
            <template #link>
              <RouterLink :to="{ name: 'exits' }" class="touch-target" data-test="exits-link">{{ t('nav.exits') }}</RouterLink>
            </template>
          </i18n-t>
          <p v-else>{{ t('proxies.noExitsDirect') }}</p>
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

.card-note,
.card-used {
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.78rem;
  line-height: 1.45;
}

.card-used {
  font-family: var(--font-mono);
  font-size: 0.74rem;
  overflow-wrap: anywhere;
}

.empty-state {
  max-width: 70ch;
  margin-top: 12px;
  padding: 12px 16px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  font-size: 0.85rem;
  line-height: 1.5;
}

.empty-state p {
  margin: 0;
}

.empty-state p + p {
  margin-top: 4px;
}

.empty-state a {
  color: var(--accent);
}

.section-note {
  max-width: 70ch;
  margin: -4px 0 12px;
  color: var(--text-muted);
  font-size: 0.8rem;
}
</style>
