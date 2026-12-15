<script setup lang="ts">
import { computed, onMounted, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Proxy, Rule } from '../types/api'
import { useApi } from '../composables/useApi'
import { useConnections } from '../composables/streams'
import { useConnectionRates } from '../composables/useConnectionRates'
import { useLatestGeneration } from '../composables/useLatestGeneration'
import { loadByRule } from '../utils/proxyLoad'
import { matchesRule, sectionsByListener } from '../utils/rules'
import { defaultDirects, rulesThroughDirect } from '../utils/direct-routes'
import RulesSection from '../components/rules/RulesSection.vue'

const { t } = useI18n()
const { fetchRules, fetchProxies } = useApi()
const { state: frame } = useConnections()
const rates = useConnectionRates(frame)
const generation = useLatestGeneration(frame)

const rules = shallowRef<Rule[] | null>(null)
const proxies = shallowRef<Record<string, Proxy> | null>(null)
const loadError = shallowRef<string | null>(null)
const search = shallowRef('')

async function load() {
  try {
    const [r, p] = await Promise.all([fetchRules(), fetchProxies()])
    rules.value = rulesThroughDirect(r, defaultDirects(p))
    proxies.value = p
    loadError.value = null
  } catch (e) {
    loadError.value = (e as Error).message
  }
}

onMounted(load)
// A config reload can change the rules; a new generation means one happened.
// It also retries a first load that failed while the controller was down.
watch(generation, (g, old) => {
  if (g !== null && g !== old) void load()
})

const hits = computed(() => loadByRule(frame.value?.connections ?? [], rates.value))
const sections = computed(() => {
  const needle = search.value.trim()
  return sectionsByListener(rules.value ?? [])
    .map((s) => ({ ...s, rules: s.rules.filter((r) => matchesRule(r, needle)) }))
    .filter((s) => s.rules.length > 0)
})
const total = computed(() => rules.value?.length ?? 0)
</script>

<template>
  <div class="rules-view">
    <header class="page-header">
      <h1 class="page-title">{{ t('rules.title') }}</h1>
      <p class="page-subtitle">{{ t('rules.subtitle') }}</p>
    </header>

    <div v-if="loadError" class="error-banner" role="alert">{{ loadError }}</div>

    <label class="search">
      <span class="visually-hidden">{{ t('rules.searchLabel') }}</span>
      <input v-model="search" type="search" :placeholder="t('rules.searchPlaceholder')" autocomplete="off" spellcheck="false" />
    </label>

    <p v-if="rules === null && !loadError" class="empty">{{ t('rules.loading') }}</p>
    <p v-else-if="total === 0 && rules" class="empty">{{ t('rules.noRules') }}</p>
    <p v-else-if="sections.length === 0 && rules" class="empty">{{ t('rules.noMatch', { q: search }) }}</p>

    <RulesSection
      v-for="s in sections"
      :key="s.inbound"
      :inbound="s.inbound"
      :rules="s.rules"
      :proxies="proxies"
      :hits="hits"
    />
  </div>
</template>

<style scoped>
.search {
  display: block;
  margin-bottom: 16px;
}

.search input {
  width: 100%;
  max-width: 420px;
  min-height: 40px;
  padding: 8px 12px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.82rem;
}

.empty {
  color: var(--text-muted);
  font-size: 0.85rem;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

@media (max-width: 600px) {
  .search input {
    min-height: 44px;
    max-width: none;
  }
}

@media (max-width: 768px), (pointer: coarse) {
  .search input {
    min-height: 44px;
  }
}
</style>
