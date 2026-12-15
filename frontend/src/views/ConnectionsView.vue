<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import type { Connection } from '../types/api'
import type { Rate } from '../utils/rates'
import { sumRates } from '../utils/rates'
import { useConnections } from '../composables/streams'
import { useApi } from '../composables/useApi'
import { useConnectionRates } from '../composables/useConnectionRates'
import { useConnectionFilter } from '../composables/useConnectionFilter'
import { useMediaQuery } from '../composables/useMediaQuery'
import { useNow } from '../composables/useNow'
import { useLatestGeneration } from '../composables/useLatestGeneration'
import { useExitNames } from '../composables/useExitNames'
import { useConnectionUsers } from '../composables/useConnectionUsers'
import { useSettingsStore } from '../stores/settings'
import { formatNumber, formatRate } from '../utils/format'
import { withUsers } from '../utils/connection-users'
import { throughDirect } from '../utils/direct-routes'
import { useI18n } from 'vue-i18n'
import ConnectionsToolbar from '../components/connections/ConnectionsToolbar.vue'
import ConnectionsTable from '../components/connections/ConnectionsTable.vue'
import ConnectionCards from '../components/connections/ConnectionCards.vue'
import ConnectionDrawer from '../components/connections/ConnectionDrawer.vue'
import ConfirmDestructive from '../components/settings/ConfirmDestructive.vue'

const { t } = useI18n()
const { state: frame, status, error: streamError } = useConnections()
const { closeConnection, closeAllConnections } = useApi()
const settings = useSettingsStore()
const now = useNow(1000)
const mobile = useMediaQuery('(max-width: 600px)')

const live = computed<Connection[]>(() => frame.value?.connections ?? [])
const liveIds = computed(() => new Set(live.value.map((c) => c.id)))
const rates = useConnectionRates(frame)
const totals = computed(() => sumRates(rates.value.values()))

// Pause freezes what's shown; frames (and rates) keep flowing underneath.
const paused = shallowRef(false)
const frozen = shallowRef<{ list: Connection[]; rates: Map<string, Rate> } | null>(null)
const pendingUpdates = shallowRef(0)

const shown = computed(() => (paused.value && frozen.value ? frozen.value.list : live.value))
const shownRates = computed(() => (paused.value && frozen.value ? frozen.value.rates : rates.value))
// Kept across frames: closing the last post-reload connection mustn't
// un-mark the older ones.
const newestGeneration = useLatestGeneration(frame)
const latestGeneration = computed(() => newestGeneration.value ?? 0)
// Everything but the drawer's raw JSON shows a listener's default route as DIRECT.
const { defaults } = useExitNames(newestGeneration, status)
const { find, names: userNames, loading: usersLoading, error: usersError } = useConnectionUsers(() => live.value)
const named = (list: Connection[]) => throughDirect(withUsers(list, find.value), defaults.value)
const shownList = computed(() => named(shown.value))

const { filter, filtered, facets, active, update, toggleSort, clear } = useConnectionFilter(shownList, shownRates)

function togglePause() {
  if (paused.value) {
    paused.value = false
    frozen.value = null
  } else {
    frozen.value = { list: live.value, rates: rates.value }
    pendingUpdates.value = 0
    paused.value = true
  }
}

// Closing: a row greys out from the click until a frame no longer has it.
const closing = shallowRef<ReadonlySet<string>>(new Set())
const actionError = shallowRef<string | null>(null)
const closeError = shallowRef<string | null>(null)

watch(frame, (f) => {
  if (paused.value && f) pendingUpdates.value++
  if (closing.value.size) {
    const still = [...closing.value].filter((id) => liveIds.value.has(id))
    if (still.length !== closing.value.size) closing.value = new Set(still)
  }
})

async function closeOne(id: string) {
  closeError.value = null
  closing.value = new Set([...closing.value, id])
  try {
    await closeConnection(id)
  } catch (e) {
    const next = new Set(closing.value)
    next.delete(id)
    closing.value = next
    closeError.value = t('connections.errors.closeOne', { message: (e as Error).message })
  }
}

const confirmOpen = shallowRef(false)
async function closeAll() {
  confirmOpen.value = false
  actionError.value = null
  closing.value = new Set(liveIds.value)
  try {
    await closeAllConnections()
  } catch (e) {
    closing.value = new Set()
    actionError.value = t('connections.errors.closeAll', { message: (e as Error).message })
  }
}

// Selection keeps the last snapshot, so a connection that just closed can still be read.
const selectedId = shallowRef<string | null>(null)
const selectedSnapshot = shallowRef<Connection | null>(null)
watch(
  [selectedId, live],
  ([id]) => {
    if (!id) {
      selectedSnapshot.value = null
      return
    }
    const current = live.value.find((c) => c.id === id) ?? shown.value.find((c) => c.id === id)
    if (current) selectedSnapshot.value = current
  },
  { immediate: true },
)

const selected = computed(() => (selectedSnapshot.value ? named([selectedSnapshot.value])[0] : null))

function select(id: string) {
  closeError.value = null
  selectedId.value = id
}

function dismiss() {
  selectedId.value = null
}

function showUser(user: string) {
  dismiss()
  update({ user })
}

const loading = computed(() => (frame.value === null && status.value !== 'error') || (!!filter.value.user && usersLoading.value))
/** Whoever the filter asks for, when they have nothing open: no other filter is to blame. */
const idleUser = computed(() => {
  const { user } = filter.value
  return user && !shownList.value.some((c) => c.user?.id === user) ? (userNames.value.get(user) ?? '') : ''
})
const subtitle = computed(() => {
  const open = live.value.length
  const parts = [t('connections.subtitle.open', { n: formatNumber(open) })]
  if (active.value) parts.push(t('connections.subtitle.shown', { n: formatNumber(filtered.value.length) }))
  parts.push(`↓ ${formatRate(totals.value.down, settings.byteUnits)}`)
  parts.push(`↑ ${formatRate(totals.value.up, settings.byteUnits)}`)
  return parts.join(' · ')
})
</script>

<template>
  <div class="connections-view">
    <header class="page-header">
      <h1 class="page-title">{{ t('connections.title') }}</h1>
      <p class="page-subtitle mono-sub" aria-live="off">{{ subtitle }}</p>
    </header>

    <div v-if="status === 'error' && streamError" class="error-banner" role="alert">{{ streamError }}</div>
    <div v-if="filter.user && usersError" class="error-banner" role="alert">{{ t('connections.errors.users', { message: usersError }) }}</div>
    <div v-if="actionError" class="error-banner" role="alert">{{ actionError }}</div>

    <ConnectionsToolbar
      :filter="filter"
      :facets="facets"
      :users="userNames"
      :active="active"
      :paused="paused"
      :pending-updates="pendingUpdates"
      :total="live.length"
      @update="update"
      @clear="clear"
      @toggle-pause="togglePause"
      @close-all="confirmOpen = true"
    />

    <p v-if="loading" class="empty">{{ t('connections.empty.loading') }}</p>
    <p v-else-if="shownList.length === 0" class="empty">{{ t('connections.empty.none') }}</p>
    <div v-else-if="filtered.length === 0" class="empty">
      {{ idleUser ? t('connections.empty.user', { name: idleUser }) : t('connections.empty.noMatch') }}
      <button type="button" class="ui-btn ui-btn--tinted" @click="clear">{{ t('connections.clearFilters') }}</button>
    </div>
    <ConnectionCards
      v-else-if="mobile"
      :connections="filtered"
      :rates="shownRates"
      :closing="closing"
      :latest-generation="latestGeneration"
      :now="now"
      @select="select"
    />
    <ConnectionsTable
      v-else
      :connections="filtered"
      :rates="shownRates"
      :closing="closing"
      :latest-generation="latestGeneration"
      :now="now"
      :sort="filter.sort"
      :dir="filter.dir"
      :selected-id="selectedId"
      @sort="toggleSort"
      @select="select"
    />

    <ConnectionDrawer
      v-if="selected && selectedSnapshot"
      :connection="selected"
      :raw="selectedSnapshot"
      :gone="!liveIds.has(selected.id)"
      :closing="closing.has(selected.id)"
      :close-error="closeError"
      :rate="rates.get(selected.id)"
      :latest-generation="latestGeneration"
      :only-theirs="!!selected.user && filter.user === selected.user.id"
      :now="now"
      @show-user="showUser"
      @dismiss="dismiss"
      @close-connection="closeOne"
    />

    <ConfirmDestructive
      :open="confirmOpen"
      :title="t('connections.confirmCloseAll.title')"
      :description="t('connections.confirmCloseAll.description', { n: formatNumber(live.length) })"
      :confirm-text="t('connections.confirmCloseAll.phrase')"
      @confirm="closeAll"
      @cancel="confirmOpen = false"
    />
  </div>
</template>

<style scoped>
.mono-sub {
  font-family: var(--font-mono);
  font-size: 0.8rem;
}

.empty {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 40px 16px;
  justify-content: center;
  color: var(--text-muted);
  font-size: 0.88rem;
  background: var(--bg-surface);
  border: 1px dashed var(--border);
  border-radius: var(--radius);
}
</style>
