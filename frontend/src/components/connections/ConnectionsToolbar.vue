<script setup lang="ts">
import { computed, shallowRef, watch, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatNumber } from '../../utils/format'
import { exitLabel } from '../../utils/direct-routes'
import { payloadLabel } from '../../utils/rules'
import type { ConnectionFilter, FacetValue, NetFilter } from '../../composables/useConnectionFilter'

const { t } = useI18n()

const props = defineProps<{
  filter: ConnectionFilter
  facets: { user: FacetValue[]; inbound: FacetValue[]; exit: FacetValue[]; rule: FacetValue[] }
  /** The hub's users' names by id; empty without any. */
  users: ReadonlyMap<string, string>
  active: boolean
  paused: boolean
  pendingUpdates: number
  total: number
}>()

const emit = defineEmits<{
  update: [patch: Partial<ConnectionFilter>]
  clear: []
  togglePause: []
  closeAll: []
}>()

// The search box is local so typing stays snappy; the URL follows after 150 ms.
const search = shallowRef(props.filter.q)
let timer: ReturnType<typeof setTimeout> | null = null
/** The value this component last wrote to the URL, until the URL echoes it back. */
let sent: string | null = null

function cancelPending() {
  if (timer) clearTimeout(timer)
  timer = null
}

watch(
  () => props.filter.q,
  (q) => {
    if (sent !== null && q === sent) {
      sent = null // our own update coming back; keep whatever is being typed
      return
    }
    // Anything else (Clear filters, back/forward, a deep link) wins over a
    // pending keystroke, so a stale debounce can't write old text back.
    sent = null
    cancelPending()
    search.value = q
  },
)
watch(search, (q) => {
  cancelPending()
  if (q === props.filter.q) return
  timer = setTimeout(() => {
    timer = null
    sent = q
    emit('update', { q })
  }, 150)
})
onBeforeUnmount(cancelPending)

function onClear() {
  cancelPending()
  sent = null
  search.value = ''
  emit('clear')
}

function onSearchKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && search.value) {
    e.preventDefault()
    search.value = ''
  }
}

const filtersOpen = shallowRef(false)
const facetCount = computed(
  () => [props.filter.user, props.filter.inbound, props.filter.exit, props.filter.rule, props.filter.group].filter(Boolean).length +
    (props.filter.net !== 'all' ? 1 : 0),
)

/** Keep a deep-linked value selectable even when no open connection has it. */
function withCurrent(list: FacetValue[], current: string, label = (v: string) => v): FacetValue[] {
  if (!current || list.some((f) => f.value === current)) return list
  return [{ value: current, label: label(current), count: 0 }, ...list]
}

const facetMenus = computed(() => [
  ...(props.users.size || props.filter.user
    ? [{ key: 'user' as const, label: t('connections.toolbar.facet.user'), options: withCurrent(props.facets.user, props.filter.user, (id) => props.users.get(id) ?? t('connections.toolbar.noSuchUser')) }]
    : []),
  { key: 'inbound' as const, label: t('connections.toolbar.facet.inbound'), options: withCurrent(props.facets.inbound, props.filter.inbound) },
  { key: 'exit' as const, label: t('connections.toolbar.facet.exit'), options: withCurrent(props.facets.exit, props.filter.exit, exitLabel) },
  { key: 'rule' as const, label: t('connections.toolbar.facet.rule'), options: withCurrent(props.facets.rule, props.filter.rule, payloadLabel) },
])

const nets = computed<{ value: NetFilter; label: string }[]>(() => [
  { value: 'all', label: t('connections.toolbar.all') },
  { value: 'tcp', label: 'TCP' },
  { value: 'udp', label: 'UDP' },
])

function onFacet(key: 'user' | 'inbound' | 'exit' | 'rule', e: Event) {
  emit('update', { [key]: (e.target as HTMLSelectElement).value })
}
</script>

<template>
  <div class="toolbar">
    <div class="toolbar-main">
      <label class="search">
        <span class="visually-hidden">{{ t('connections.toolbar.search') }}</span>
        <svg aria-hidden="true" class="search-icon" width="14" height="14" viewBox="0 0 16 16" fill="none">
          <circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="1.4" />
          <path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
        </svg>
        <input
          v-model="search"
          type="search"
          :placeholder="users.size ? t('connections.toolbar.searchPlaceholderUsers') : t('connections.toolbar.searchPlaceholder')"
          autocomplete="off"
          spellcheck="false"
          @keydown="onSearchKey"
        />
      </label>

      <button
        type="button"
        class="ui-btn filters-toggle"
        :aria-expanded="filtersOpen"
        aria-controls="connection-facets"
        @click="filtersOpen = !filtersOpen"
      >
        {{ t('connections.toolbar.filters') }}<span v-if="facetCount" class="pill">{{ facetCount }}</span>
      </button>

      <div class="actions">
        <button type="button" class="ui-btn" :aria-pressed="paused" @click="emit('togglePause')">
          <svg v-if="!paused" aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
            <rect x="2.5" y="2" width="2.2" height="8" rx="0.6" fill="currentColor" />
            <rect x="7.3" y="2" width="2.2" height="8" rx="0.6" fill="currentColor" />
          </svg>
          <svg v-else aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M3 2l7 4-7 4z" fill="currentColor" />
          </svg>
          {{ paused ? t('connections.toolbar.resume') : t('connections.toolbar.pause') }}
        </button>
        <button type="button" class="ui-btn ui-btn--danger" :disabled="total === 0" @click="emit('closeAll')">{{ t('connections.toolbar.closeAll') }}</button>
      </div>
    </div>

    <div id="connection-facets" class="facets" :class="{ open: filtersOpen }">
      <label v-for="m in facetMenus" :key="m.key" class="facet">
        <span class="facet-label">{{ m.label }}</span>
        <select :value="filter[m.key]" @change="onFacet(m.key, $event)">
          <option value="">{{ t('connections.toolbar.all') }}</option>
          <option v-for="o in m.options" :key="o.value" :value="o.value">{{ o.label }} ({{ o.count }})</option>
        </select>
      </label>

      <div class="net" role="group" :aria-label="t('connections.toolbar.network')">
        <button
          v-for="n in nets"
          :key="n.value"
          type="button"
          class="net-btn"
          :class="{ on: filter.net === n.value }"
          :aria-pressed="filter.net === n.value"
          @click="emit('update', { net: n.value })"
        >
          {{ n.label }}
        </button>
      </div>

      <span v-if="filter.group" class="chip">
        <i18n-t keypath="connections.toolbar.groupChip" scope="global">
          <template #name><strong>{{ filter.group }}</strong></template>
        </i18n-t>
        <button type="button" class="chip-x" :aria-label="t('connections.toolbar.removeGroup')" @click="emit('update', { group: '' })">×</button>
      </span>

      <button v-if="active" type="button" class="ui-btn ui-btn--ghost" @click="onClear">{{ t('connections.clearFilters') }}</button>
    </div>

    <button v-if="paused && pendingUpdates > 0" type="button" class="updates" @click="emit('togglePause')">
      {{ t('connections.toolbar.pendingUpdates', { n: formatNumber(pendingUpdates) }, pendingUpdates) }}
    </button>
  </div>
</template>

<style scoped>
.toolbar {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-bottom: 16px;
}

.toolbar-main {
  display: flex;
  align-items: center;
  gap: 10px;
}

.search {
  flex: 1;
  min-width: 0;
  position: relative;
  display: flex;
  align-items: center;
}

.search-icon {
  position: absolute;
  left: 12px;
  color: var(--text-muted);
  pointer-events: none;
}

.search input {
  width: 100%;
  min-height: 40px;
  padding: 8px 12px 8px 34px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.82rem;
  transition: border-color 0.2s;
}

.actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.filters-toggle {
  display: none;
}

.pill {
  margin-left: 4px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--accent-glow-strong);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 0.7rem;
}

.facets {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.facet {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.facet-label {
  font-size: 0.75rem;
  color: var(--text-muted);
}

.facet select {
  min-height: 36px;
  max-width: 220px;
  padding: 6px 8px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.76rem;
  text-overflow: ellipsis;
}

.net {
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  overflow: hidden;
}

.net-btn {
  min-height: 36px;
  padding: 6px 12px;
  border: none;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 0.74rem;
  cursor: pointer;
}

.net-btn + .net-btn {
  border-left: 1px solid var(--border);
}

.net-btn.on {
  background: var(--accent-glow);
  color: var(--accent);
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 4px 4px 10px;
  border: 1px solid var(--border-accent);
  border-radius: 999px;
  font-size: 0.75rem;
  color: var(--text-secondary);
}

.chip strong {
  font-family: var(--font-mono);
  color: var(--accent);
  font-weight: 500;
}

.chip-x {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.updates {
  align-self: center;
  padding: 6px 14px;
  min-height: 36px;
  border-radius: 999px;
  border: 1px solid var(--border-accent);
  background: var(--accent-glow);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 0.75rem;
  cursor: pointer;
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
  .toolbar-main {
    flex-wrap: wrap;
  }

  .search {
    flex-basis: 100%;
  }

  .search input,
  .facet select,
  .net-btn,
  .updates {
    min-height: 44px;
  }

  .chip-x {
    width: 44px;
    height: 44px;
    margin: -10px -4px -10px 0;
  }

  .filters-toggle {
    display: inline-flex;
  }

  .actions {
    margin-left: auto;
  }

  .facets:not(.open) {
    display: none;
  }

  .facets {
    flex-direction: column;
    /* A wrapping column sizes its line to the widest content (long rule
       labels), which widened the page; one line takes the container width. */
    flex-wrap: nowrap;
    align-items: stretch;
  }

  .facet {
    justify-content: space-between;
  }

  .facet select {
    flex: 1;
    /* A select's intrinsic width is its longest option; let it shrink to the row. */
    min-width: 0;
    max-width: none;
  }

  .net {
    align-self: stretch;
  }

  .net-btn {
    flex: 1;
  }
}

/* Touch sizes on phones and tablets, and on touch screens at any width (the layout stays desktop). */
@media (max-width: 768px), (pointer: coarse) {
  .search input,
  .facet select,
  .net-btn,
  .updates {
    min-height: 44px;
  }
}
</style>
