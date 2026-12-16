<script setup lang="ts">
// The listeners with where their traffic goes, a line each, and the search over them. A search opens
// the lines it finds something in and leaves the rules that match.
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { RouteLocationRaw } from 'vue-router'
import type { EntryRow } from '../../types/hub'
import type { Load } from '../../utils/proxyLoad'
import { findRoute, type ListenerRoute } from './listener-routes'
import ListenerRouteRow from './ListenerRouteRow.vue'

const props = defineProps<{
  routes: ListenerRoute[]
  loads: ReadonlyMap<string, Load>
  hits: ReadonlyMap<string, Load>
  groupLinks: ReadonlyMap<string, RouteLocationRaw | null>
  linkOf: (row: EntryRow) => RouteLocationRaw | null
  empty: string
}>()
const { t } = useI18n()

const search = shallowRef('')
const needle = computed(() => search.value.trim())
const shown = computed(() => (needle.value ? props.routes.flatMap((r) => findRoute(r, needle.value) ?? []) : props.routes))

/** Lines opened by hand, and while a search holds them open, those closed by hand. */
const toggled = shallowRef<ReadonlySet<string>>(new Set())
const closed = shallowRef<ReadonlySet<string>>(new Set())
watch(needle, () => (closed.value = new Set()))
const flip = (set: ReadonlySet<string>, key: string) => new Set(set.has(key) ? [...set].filter((k) => k !== key) : [...set, key])
const isOpen = (r: ListenerRoute) => r.parts.length > 0 && (needle.value ? !closed.value.has(r.key) : toggled.value.has(r.key))
function toggle(key: string) {
  if (needle.value) closed.value = flip(closed.value, key)
  else toggled.value = flip(toggled.value, key)
}
</script>

<template>
  <p v-if="!routes.length" class="routes-empty" data-test="routes-empty">{{ empty }}</p>
  <div v-else class="routes">
    <label class="search">
      <span class="visually-hidden">{{ t('routing.listeners.searchLabel') }}</span>
      <input v-model="search" class="search-input" type="search" :placeholder="t('routing.listeners.searchPlaceholder')" autocomplete="off" spellcheck="false" data-test="routes-search" />
    </label>
    <p v-if="!shown.length" class="routes-empty" role="status" data-test="routes-none">{{ t('routing.listeners.noMatch', { q: needle }) }}</p>
    <ul v-else class="routes-list" :aria-label="t('routing.listeners.title')">
      <ListenerRouteRow
        v-for="r in shown"
        :key="r.key"
        :route="r"
        :open="isOpen(r)"
        :load="r.inbound ? loads.get(r.inbound) : undefined"
        :hits="hits"
        :group-links="groupLinks"
        :change="r.row ? linkOf(r.row) : null"
        @toggle="toggle(r.key)"
      />
    </ul>
  </div>
</template>

<style scoped>
/* The lines lay themselves out by the list's width: beside the form it's narrow on any screen. */
.routes {
  container: routes / inline-size;
}

.routes-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.routes-empty {
  margin: 0;
  padding: 4px 0;
  font-size: 0.85rem;
  color: var(--text-secondary);
}

.search {
  display: block;
  margin-bottom: 8px;
}

.search-input {
  width: 100%;
  max-width: 26rem;
  min-height: 36px;
  padding: 6px 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: var(--font-display);
  font-size: 0.82rem;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

@media (max-width: 768px), (pointer: coarse) {
  .search-input {
    max-width: none;
    min-height: 44px;
  }
}
</style>
