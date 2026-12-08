<script setup lang="ts">
// The Users page (specs/31-users.md): the people with access to the listeners shared with users.
// The hub answers a change at once and applies it a moment later, with no revision: users aren't
// in History, so nothing here goes through the review dialog.
import { computed, defineAsyncComponent, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import DataCard from '../components/common/DataCard.vue'
import ConfirmDestructive from '../components/settings/ConfirmDestructive.vue'
import UserDialog from '../components/users/UserDialog.vue'
import UserRow, { type UserAction } from '../components/users/UserRow.vue'
import { mayBeSelfSigned } from '../components/listeners/listener-info'
import { useHubUsage } from '../composables/useHubUsage'
import { useHubEntries } from '../composables/useHubEntries'
import { detailsOf, useHubUsers, type UserDetails } from '../composables/useHubUsers'
import { useSessionStore } from '../stores/session'
import type { User } from '../types/hub'

const { t } = useI18n()
const session = useSessionStore()
const { list, error, add, update, rotate, remove } = useHubUsers()

const running = computed(() => new Set(list.value?.listeners.filter((l) => l.enabled).map((l) => l.id)))
const leftOut = computed(() => list.value?.listeners.filter((l) => l.left_out) ?? [])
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

// ── Add and change ──
const dialog = shallowRef<{ user: User | null } | null>(null)
async function save(details: UserDetails) {
  const user = dialog.value?.user
  if (user) return update(user.id, details)
  const added = await add(details)
  dialog.value = null
  // Their config or link, unless there are several to choose from.
  const ready = added.listeners.filter((l) => running.value.has(l.id))
  if (ready.length === 1) show(added, ready[0].id)
}

// ── Their config or link ──
// The dialog and its QR encoder load on first use.
const ShareDialog = defineAsyncComponent(() => import('../components/listeners/ShareDialog.vue'))
const sharing = shallowRef<{ user: User; listener: number; link: boolean } | null>(null)
const shareUsed = shallowRef(false)
const entries = useHubEntries()
/** The listener has a certificate of its own, which a link may say not to check. */
const selfSigned = computed(() => {
  const rows = entries.view.value?.rows ?? []
  const row = rows.find((r) => r.source === 'panel' && r.id === sharing.value?.listener)
  return !!sharing.value?.link && mayBeSelfSigned(row?.entry ?? null, rows)
})
function show(user: User, listener: number) {
  const link = user.listeners.some((l) => l.id === listener && l.port !== undefined)
  shareUsed.value = true
  sharing.value = { user, listener, link }
  if (link) void entries.load()
}

// ── Disable, new keys, delete ──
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
  // Someone whose time is up needs a later date first.
  if (action === 'edit' || (action === 'toggle' && user.disabled === 'expired')) dialog.value = { user }
  else if (action === 'toggle') void run(user, () => update(user.id, { ...detailsOf(user), enabled: !user.enabled }))
  else asked.value = { what: action, user }
}
</script>

<template>
  <div class="users-view">
    <header class="page-header">
      <h1 class="page-title">{{ t('users.title') }}</h1>
      <p class="page-subtitle">{{ t('users.subtitle') }}</p>
    </header>

    <p v-if="error" class="error-banner" role="alert">{{ t('users.loadError', { message: error }) }}</p>
    <p v-if="failed" class="error-banner" role="alert" data-test="users-failed">{{ t('users.failed', { message: failed }) }}</p>
    <p v-if="list?.apply.state === 'failed'" class="error-banner" role="alert" data-test="users-apply-failed">{{ t('users.notRunning', { message: list.apply.message ?? '' }) }}</p>

    <p v-for="l in leftOut" :key="l.id" class="users-left-out" role="status" data-test="users-left-out">
      {{ t(l.ports ? 'users.leftOutPorts' : 'users.leftOutAddresses', { n: l.left_out, listener: l.name ?? `#${l.id}` }, l.left_out) }}
    </p>

    <section v-if="list && !list.listeners.length" class="users-start" data-test="users-start">
      <p>{{ t('users.start') }}</p>
      <RouterLink v-if="canShare" class="ui-btn ui-btn--tinted" :to="{ name: 'listeners' }">{{ t('users.startLink') }}</RouterLink>
    </section>

    <DataCard v-if="list" :title="t('users.listLabel')">
      <template #header-actions>
        <button type="button" class="ui-btn ui-btn--tinted ui-btn--small" data-test="users-add" @click="dialog = { user: null }">{{ t('users.add') }}</button>
      </template>
      <p v-if="!list.users.length" class="users-empty" data-test="users-empty">{{ t('users.empty') }}</p>
      <ul v-else class="users" :aria-label="t('users.listLabel')">
        <UserRow v-for="u in list.users" :key="u.id" :user="u" :listeners="list.listeners" :running="running" :busy="busy === u.id" :usage="usage?.counted ? (usageOf.get(u.id) ?? null) : undefined" @usage="showUsage(u)" @action="act($event, u)" @show="show(u, $event)" />
      </ul>
      <p v-if="usage?.counted === false && list.users.length" class="users-empty users-uncounted" data-test="users-uncounted">{{ t('users.usage.uncounted') }}</p>
      <!-- Always in the page, so the announcement is heard when the text changes. -->
      <p class="users-pending" role="status" aria-live="polite" data-test="users-pending">{{ list.apply.state === 'pending' ? t('users.pending') : '' }}</p>
    </DataCard>

    <UserDialog :open="!!dialog" :user="dialog?.user ?? null" :listeners="list?.listeners ?? []" :save="save" @close="dialog = null" />
    <ShareDialog
      v-if="shareUsed"
      :open="!!sharing"
      :target="sharing ? { id: sharing.listener } : null"
      :user="sharing ? { id: sharing.user.id, name: sharing.user.name, link: sharing.link } : null"
      :name="sharing?.user.name ?? ''"
      :self-signed="selfSigned"
      @close="sharing = null"
    />
    <UsageDialog v-if="usageUsed" :open="!!usageShown" :user="usageShown" @close="usageShown = null" />
    <ConfirmDestructive
      :open="!!asked"
      :title="asked?.what === 'rotate' ? t('users.confirm.rotate') : t('users.confirm.delete')"
      :description="asked?.what === 'rotate' ? t('users.confirm.rotateText', { name: asked.user.name }) : t('users.confirm.deleteText', { name: asked?.user.name ?? '' })"
      :confirm-text="asked?.user.name ?? ''"
      @confirm="confirmed"
      @cancel="asked = null"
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

.users-start {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid var(--border-accent);
  border-radius: var(--radius);
  font-size: 0.85rem;
  line-height: 1.5;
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

.users-start p {
  flex: 1 1 18rem;
  margin: 0;
  max-width: 65ch;
}

.users {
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
