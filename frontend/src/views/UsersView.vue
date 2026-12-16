<script setup lang="ts">
// The Users page (specs/31-users.md): the people with access to the listeners shared with users.
// The hub answers a change at once and applies it a moment later, with no revision: users aren't
// in History, so nothing here goes through the review dialog.
// The listeners they connect through are shared from here too (specs/35-simpler-flows.md): the
// Shared listeners line opens the dialog the Listeners page has.
import { computed, defineAsyncComponent, nextTick, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import DataCard from '../components/common/DataCard.vue'
import ConfirmDestructive from '../components/settings/ConfirmDestructive.vue'
import BulkBar, { type BulkAction } from '../components/users/BulkBar.vue'
import BulkDialog from '../components/users/BulkDialog.vue'
import UserDialog from '../components/users/UserDialog.vue'
import UserRow, { type UserAction } from '../components/users/UserRow.vue'
import ListenerUsersDialog from '../components/listeners/ListenerUsersDialog.vue'
import { layers, mayBeSelfSigned, rowKey, useLabel } from '../components/listeners/listener-info'
import { useListenerSharing, type SharingItem } from '../composables/useListenerSharing'
import { sharedBy } from '../forms/user-sharing'
import { useHubUsage } from '../composables/useHubUsage'
import { useHubEntries } from '../composables/useHubEntries'
import { detailsOf, useHubUsers, type UserDetails } from '../composables/useHubUsers'
import { useSessionStore } from '../stores/session'
import type { BulkChange, User } from '../types/hub'

const { t } = useI18n()
const router = useRouter()
const session = useSessionStore()
const { list, error, add, update, rotate, remove, changeAll, reload } = useHubUsers()
const entries = useHubEntries()

const running = computed(() => new Set(list.value?.listeners.filter((l) => l.enabled).map((l) => l.id)))
const leftOut = computed(() => list.value?.listeners.filter((l) => l.left_out) ?? [])
const limits = computed(() => session.features.includes('user-limits'))
const canShare = computed(() => session.features.includes('forms-listeners'))

// ── What they moved ──
const { usage } = useHubUsage(() => (session.features.includes('user-usage') ? { range: 'month' } : null))
const usageOf = computed(() => new Map(usage.value?.users.map((u) => [u.id, u])))
const UsageDialog = defineAsyncComponent(() => import('../components/users/UsageDialog.vue'))
const usageUsed = shallowRef(false)
const usageShown = shallowRef<User | null>(null)
function showUsage(user: User) {
  usageUsed.value = true
  usageShown.value = user
}

// ── Search ──
/** A list this long is searched; a shorter one is all in view. */
const SEARCH_FROM = 6
const search = shallowRef('')
const searchable = computed(() => (list.value?.users.length ?? 0) >= SEARCH_FROM || search.value !== '')
const shown = computed(() => {
  const needle = search.value.trim().toLowerCase()
  const users = list.value?.users ?? []
  return needle ? users.filter((u) => u.name.toLowerCase().includes(needle) || u.note.toLowerCase().includes(needle)) : users
})

// ── Add and change ──
const dialog = shallowRef<{ user: User | null } | null>(null)
async function save(details: UserDetails) {
  const user = dialog.value?.user
  if (user) return update(user.id, details)
  const added = await add(details)
  dialog.value = null
  // A search would hide them.
  search.value = ''
  // What they came to add someone for: their config or link.
  show(added)
}

// ── Their config or link ──
// The dialog and its QR encoder load on first use.
const ShareDialog = defineAsyncComponent(() => import('../components/listeners/ShareDialog.vue'))
const sharing = shallowRef<{ user: User; listener: number } | null>(null)
const shareUsed = shallowRef(false)
/** They have a link to it, not a WireGuard config. */
const shareLink = computed(() => !!sharing.value?.user.listeners.some((l) => l.id === sharing.value?.listener && !l.public_key))
/** The listener has a certificate of its own, which a link may say not to check. */
const selfSigned = computed(() => {
  const rows = entries.view.value?.rows ?? []
  const row = rows.find((r) => r.source === 'panel' && r.id === sharing.value?.listener)
  return shareLink.value && mayBeSelfSigned(row?.entry ?? null, rows)
})
/** Each listener they have a config or link for: the dialog switches between them. */
const choices = computed(() => sharing.value?.user.listeners.filter((l) => l.has_config).map((l) => ({ id: l.id, label: l.name ?? `#${l.id}`, off: !running.value.has(l.id) })) ?? [])
/** Opens on `listener`, or on the first of theirs that runs. */
function show(user: User, listener?: number) {
  const id = listener ?? user.listeners.find((l) => l.has_config && running.value.has(l.id))?.id
  if (id === undefined) return
  shareUsed.value = true
  sharing.value = { user, listener: id }
  if (shareLink.value && entries.view.value === null) void entries.load()
}

// ── The listeners they connect through ──
if (canShare.value) void entries.load()
const listenerSharing = useListenerSharing({
  entries,
  rows: () => entries.view.value?.rows ?? [],
  reload: () => Promise.all([entries.load(), reload()]),
})
/** The panel's listeners, as the sharing dialog takes them. */
const listenerItems = computed<Array<SharingItem & { layers: string }>>(() =>
  (entries.view.value?.rows ?? [])
    .filter((r) => r.source === 'panel' && r.kind === 'server' && r.id !== undefined)
    .map((r) => ({ key: rowKey(r), label: useLabel(r), layers: layers(r.entry), row: r })),
)
/** Those that could be shared and aren't. */
const candidates = computed(() => listenerItems.value.filter((i) => i.row.users === undefined && sharedBy(i.row.entry)))
/** The shared ones as the hub lists them, each with its row when this page may change it. */
const sharedListeners = computed(() =>
  (list.value?.listeners ?? []).map((l) => ({ id: l.id, name: l.name ?? `#${l.id}`, item: canShare.value ? (listenerItems.value.find((i) => i.row.id === l.id) ?? null) : null })),
)
const sharingItem = computed(() => listenerItems.value.find((i) => i.key === listenerSharing.of.value) ?? null)
/** The list of listeners to share, asked for. With nothing shared it is the page's start, and always there. */
const picking = shallowRef(false)
let sharingOpener: HTMLElement | null = null
/** `from` is the button clicked: Safari doesn't focus a button it clicks, so the focused element isn't it. */
async function openSharing(key: string, from: EventTarget | null) {
  sharingOpener = from instanceof HTMLElement ? from : null
  // The rows were read when the page opened: someone may have shared it, or changed it, since.
  await entries.load()
  listenerSharing.of.value = key
}
const pickButton = shallowRef<HTMLButtonElement | null>(null)
const sharedTitle = shallowRef<HTMLElement | null>(null)
async function closeSharing() {
  const key = listenerSharing.of.value
  listenerSharing.of.value = null
  // Shared, it has left the list to choose from; cancelled, the list stays as it was.
  if (!candidates.value.some((c) => c.key === key)) picking.value = false
  // Once the dialog has closed (a tick after the page has changed): the button that opened it may
  // be gone, the listener being shared now, and the browser then leaves focus nowhere.
  await nextTick()
  await nextTick()
  ;(sharingOpener?.isConnected ? sharingOpener : (pickButton.value ?? sharedTitle.value))?.focus()
}

// ── Disable, start a quota again, new keys, delete ──
const busy = shallowRef<string | null>(null)
const failed = shallowRef<string | null>(null)
async function run(user: User, change: () => Promise<void>) {
  busy.value = user.id
  failed.value = null
  try {
    await change()
  } catch (e) {
    failed.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = null
  }
}

const asked = shallowRef<{ what: 'rotate' | 'delete'; user: User } | null>(null)
function confirmed() {
  const a = asked.value
  asked.value = null
  if (a) void run(a.user, () => (a.what === 'rotate' ? rotate(a.user.id) : remove(a.user.id)))
}

function act(action: UserAction, user: User) {
  if (action === 'connections') void router.push({ name: 'connections', query: { user: user.id } })
  // Someone whose time is up needs a later date first.
  else if (action === 'edit' || (action === 'toggle' && user.disabled === 'expired')) dialog.value = { user }
  else if (action === 'toggle') void run(user, () => update(user.id, { ...detailsOf(user), enabled: !detailsOf(user).enabled }))
  else if (action === 'restart') void run(user, async () => void (await changeAll([user.id], { action: 'restart_quota' })))
  else asked.value = { what: action, user }
}

// ── Several at once ──
const selecting = shallowRef(false)
const picked = shallowRef<string[]>([])
/** Those of them who are still there. */
const selected = computed({
  get: () => picked.value.filter((id) => list.value?.users.some((u) => u.id === id)),
  set(ids) {
    picked.value = ids
    bulkDone.value = ''
  },
})
const bulkBusy = shallowRef(false)
const bulkDone = shallowRef('')
const bulkAsked = shallowRef<'days' | 'quota' | 'delete' | null>(null)
const doomed = computed(() => {
  const names = list.value?.users.filter((u) => selected.value.includes(u.id)).map((u) => u.name) ?? []
  return names.slice(0, 10).join(', ') + (names.length > 10 ? '…' : '')
})

function toggleSelecting() {
  selecting.value = !selecting.value
  selected.value = []
}
const pick = (id: string, on: boolean) => (selected.value = on ? [...selected.value, id] : selected.value.filter((x) => x !== id))

async function changeSelected(change: BulkChange) {
  const ids = selected.value
  const changed = await changeAll(ids, change)
  bulkDone.value = t(change.action === 'delete' ? 'users.bulk.deleted' : 'users.bulk.changed', { changed, n: ids.length }, ids.length)
}
async function runSelected(change: BulkChange) {
  bulkBusy.value = true
  failed.value = null
  try {
    await changeSelected(change)
  } catch (e) {
    failed.value = e instanceof Error ? e.message : String(e)
  } finally {
    bulkBusy.value = false
  }
}
function actOnSelected(action: BulkAction) {
  if (action === 'restart') void runSelected({ action: 'restart_quota' })
  else bulkAsked.value = action
}
function confirmedSelected() {
  bulkAsked.value = null
  void runSelected({ action: 'delete' })
}
</script>

<template>
  <div class="users-view">
    <header class="page-header">
      <h1 class="page-title">{{ t('users.title') }}</h1>
      <p class="page-subtitle">{{ t('users.subtitle') }}</p>
    </header>

    <p v-if="error" class="error-banner" role="alert">{{ t('users.loadError', { message: error }) }}</p>
    <!-- The listeners couldn't be read: the page says so, not that there are none to share. -->
    <p v-if="canShare && entries.error.value" class="error-banner" role="alert" data-test="users-entries-error">{{ t('users.loadError', { message: entries.error.value.message }) }}</p>
    <p v-if="failed" class="error-banner" role="alert" data-test="users-failed">{{ t('users.failed', { message: failed }) }}</p>
    <p v-if="list?.apply.state === 'failed'" class="error-banner" role="alert" data-test="users-apply-failed">{{ t('users.notRunning', { message: list.apply.message ?? '' }) }}</p>

    <p v-for="l in leftOut" :key="l.id" class="users-left-out" role="status" data-test="users-left-out">
      {{ t(l.ports ? 'users.leftOutPorts' : l.paths ? 'users.leftOutPaths' : 'users.leftOutAddresses', { n: l.left_out, listener: l.name ?? `#${l.id}` }, l.left_out) }}
    </p>

    <section v-if="list" class="users-shared" :class="{ 'users-shared--start': !list.listeners.length }" aria-labelledby="users-shared-title" data-test="users-shared">
      <h2 id="users-shared-title" ref="sharedTitle" class="users-shared-title" tabindex="-1">{{ t('users.shared.title') }}</h2>
      <p v-if="!list.listeners.length" class="users-shared-text" data-test="users-start">
        {{ !canShare || !entries.view.value ? t('users.shared.none') : candidates.length ? t('users.shared.start') : t('users.shared.noListeners') }}
      </p>
      <ul v-else class="users-shared-list" data-test="shared-listeners">
        <li v-for="l in sharedListeners" :key="l.id">
          <button v-if="l.item" type="button" class="ui-btn ui-btn--small users-shared-name" :aria-label="t('users.shared.manage', { name: l.name })" data-test="shared-listener" @click="openSharing(l.item.key, $event.currentTarget)">{{ l.name }}</button>
          <span v-else class="users-shared-name users-shared-name--plain" data-test="shared-listener">{{ l.name }}</span>
        </li>
        <li v-if="canShare && candidates.length">
          <button ref="pickButton" type="button" class="ui-btn ui-btn--small ui-btn--ghost" :aria-expanded="picking" aria-controls="users-share-candidates" data-test="share-listener" @click="picking = !picking">{{ t('users.shared.share') }}</button>
        </li>
      </ul>
      <div v-if="canShare && candidates.length && (picking || !list.listeners.length)" id="users-share-candidates" class="users-candidates-box">
        <p v-if="list.listeners.length" id="users-candidates-title" class="users-shared-text">{{ t('users.shared.candidates') }}</p>
        <ul class="users-candidates" :aria-labelledby="list.listeners.length ? 'users-candidates-title' : 'users-shared-title'" data-test="share-candidates">
          <li v-for="c in candidates" :key="c.key">
            <button type="button" class="ui-btn users-candidate" :class="{ 'ui-btn--tinted': !list.listeners.length }" :aria-label="t('users.shared.shareNamed', { name: c.label })" data-test="share-candidate" @click="openSharing(c.key, $event.currentTarget)">
              <span class="users-shared-name--plain">{{ c.label }}</span>
              <span class="users-candidate-kind">{{ c.layers }}</span>
            </button>
          </li>
        </ul>
      </div>
      <RouterLink v-if="canShare && entries.view.value && !list.listeners.length && !candidates.length" class="ui-btn ui-btn--tinted" :to="{ name: 'listeners' }">{{ t('users.startLink') }}</RouterLink>
    </section>

    <DataCard v-if="list" :title="t('users.listLabel')">
      <template #header-actions>
        <div class="users-head">
          <button v-if="limits && (selecting || list.users.length > 1)" type="button" class="ui-btn ui-btn--small" data-test="users-select" @click="toggleSelecting">{{ selecting ? t('users.bulk.done') : t('users.bulk.select') }}</button>
          <button v-if="!selecting" type="button" class="ui-btn ui-btn--tinted ui-btn--small" data-test="users-add" @click="dialog = { user: null }">{{ t('users.add') }}</button>
        </div>
      </template>
      <div v-if="searchable" class="users-search">
        <label class="users-search-field">
          <span class="visually-hidden">{{ t('users.search.label') }}</span>
          <input v-model="search" type="search" :placeholder="t('users.search.placeholder')" autocomplete="off" spellcheck="false" data-test="users-search" />
        </label>
        <p class="users-search-count" role="status" data-test="users-search-count">{{ search.trim() ? t('users.search.count', { shown: shown.length, n: list.users.length }) : '' }}</p>
      </div>
      <BulkBar v-if="selecting" v-model="selected" :users="shown" :busy="bulkBusy" :done="bulkDone" @action="actOnSelected" />
      <p v-if="!list.users.length" class="users-empty" data-test="users-empty">{{ t('users.empty') }}</p>
      <p v-else-if="!shown.length" class="users-empty" data-test="users-no-match">{{ t('users.search.none', { q: search.trim() }) }}</p>
      <ul v-else class="users" :aria-label="t('users.listLabel')">
        <UserRow
          v-for="u in shown"
          :key="u.id"
          :user="u"
          :listeners="list.listeners"
          :running="running"
          :busy="busy === u.id"
          :usage="usage?.counted ? (usageOf.get(u.id) ?? null) : undefined"
          :selecting="selecting"
          :selected="selected.includes(u.id)"
          @update:selected="pick(u.id, $event)"
          @usage="showUsage(u)"
          @action="act($event, u)"
          @show="show(u)"
        />
      </ul>
      <p v-if="usage?.counted === false && list.users.length" class="users-empty users-uncounted" data-test="users-uncounted">{{ t('users.usage.uncounted') }}</p>
      <!-- Always in the page, so the announcement is heard when the text changes. -->
      <p class="users-pending" role="status" aria-live="polite" data-test="users-pending">{{ list.apply.state === 'pending' ? t('users.pending') : '' }}</p>
    </DataCard>

    <UserDialog :open="!!dialog" :user="dialog?.user ?? null" :listeners="list?.listeners ?? []" :limits="limits" :save="save" @close="dialog = null" />
    <ShareDialog
      v-if="shareUsed"
      :open="!!sharing"
      :target="sharing ? { id: sharing.listener } : null"
      :user="sharing ? { id: sharing.user.id, name: sharing.user.name, link: shareLink } : null"
      :name="sharing?.user.name ?? ''"
      :self-signed="selfSigned"
      :choices="choices"
      @choose="sharing && show(sharing.user, $event)"
      @close="sharing = null"
    />
    <ListenerUsersDialog v-if="canShare" :open="!!sharingItem" :item="sharingItem" v-bind="listenerSharing.offers.value" :apply="listenerSharing.apply" here @close="closeSharing" />
    <UsageDialog v-if="usageUsed" :open="!!usageShown" :user="usageShown" @close="usageShown = null" />
    <ConfirmDestructive
      :open="!!asked"
      :title="asked?.what === 'rotate' ? t('users.confirm.rotate') : t('users.confirm.delete')"
      :description="asked?.what === 'rotate' ? t('users.confirm.rotateText', { name: asked.user.name }) : t('users.confirm.deleteText', { name: asked?.user.name ?? '' })"
      :confirm-text="asked?.user.name ?? ''"
      @confirm="confirmed"
      @cancel="asked = null"
    />
    <BulkDialog :what="bulkAsked === 'delete' ? null : bulkAsked" :count="selected.length" :save="changeSelected" @close="bulkAsked = null" />
    <ConfirmDestructive
      :open="bulkAsked === 'delete'"
      :title="t('users.bulk.deleteTitle')"
      :description="t('users.bulk.deleteText', { names: doomed })"
      :confirm-text="String(selected.length)"
      @confirm="confirmedSelected"
      @cancel="bulkAsked = null"
    />
  </div>
</template>

<style scoped>
.users-view {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.users-shared {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  min-width: 0;
}

/* Nothing shared yet: the page's start, in a frame. */
.users-shared--start {
  flex-direction: column;
  align-items: flex-start;
  padding: 16px;
  border: 1px solid var(--border-accent);
  border-radius: var(--radius);
}

.users-shared-title {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  font-weight: 500;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.users-shared-text {
  margin: 0;
  max-width: 65ch;
  font-size: 0.85rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.users-shared-list,
.users-candidates {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.users-candidates-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-basis: 100%;
  min-width: 0;
}

.users-shared-name {
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
}

.users-shared-name--plain {
  font-family: var(--font-mono);
  font-size: 0.82rem;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.users-candidate {
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  text-align: left;
}

.users-candidate-kind {
  font-size: 0.75rem;
  color: var(--text-secondary);
}

.users-left-out {
  margin: 0;
  padding: 12px 16px;
  border: 1px solid var(--warning);
  border-radius: var(--radius);
  font-size: 0.85rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.users-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
}

.users-search {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  margin-bottom: 16px;
}

.users-search-field {
  flex: 0 1 20rem;
  min-width: 0;
}

.users-search-field input {
  width: 100%;
  min-height: 40px;
  padding: 8px 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 0.85rem;
}

.users-search-count {
  margin: 0;
  font-size: 0.8rem;
  color: var(--text-secondary);
}

@media (max-width: 768px), (pointer: coarse) {
  .users-search-field input {
    min-height: 44px;
  }
}

@media (max-width: 600px) {
  .users-search-field {
    flex-basis: 100%;
  }
}

/* A row's layout follows the list's width (UserRow). */
.users {
  container: users / inline-size;
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.users-pending {
  margin: 0;
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.users-pending:not(:empty) {
  margin-top: 14px;
}

.users-empty {
  margin: 0;
  font-size: 0.85rem;
  color: var(--text-secondary);
}

.users-uncounted {
  margin-top: 14px;
}
</style>
