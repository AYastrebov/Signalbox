<script setup lang="ts">
// A WireGuard listener's clients (specs/32-amneziawg.md, stage 2): their names and addresses, each
// with its traffic and when it was last seen, Show config, Rename and Remove, and Add client. The hub makes a new client's keys and picks
// its address; adding and removing then go through the page's review like any change to the
// listener (`add`, `remove`), and a rename changes no config. A listener in the YAML editor shows
// its clients; Adopt it to add or remove one.
import { computed, nextTick, shallowRef, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHubEntries } from '../../composables/useHubEntries'
import { useNow } from '../../composables/useNow'
import { useSettingsStore } from '../../stores/settings'
import type { PeerTotals } from '../../types/api'
import type { WireguardClient } from '../../types/hub'
import { formatBytes, formatSince } from '../../utils/format'
import type { ListenerItem } from './ListenerRow.vue'

/** A new client, ready to review: the listener with it. */
export interface NewClient {
  entry: Record<string, unknown>
  key: string
  name: string
  /** The hub made its key, so there is a config to show. */
  config: boolean
}

const props = defineProps<{
  open: boolean
  item: ListenerItem | null
  /** The controller's counts; absent before they arrive, and from a shoes that has none. */
  totals?: PeerTotals[]
  /** On a listener shared with users (spec 31): makes the client one of them. Says what went wrong, or null. */
  makeUser?: (key: string) => Promise<string | null>
}>()
const emit = defineEmits<{ close: []; show: [client: { key: string; name: string }]; add: [NewClient]; remove: [client: { key: string; name: string }]; disable: [] }>()
const { t } = useI18n()
const hub = useHubEntries()

const dialog = shallowRef<HTMLDialogElement | null>(null)
const heading = shallowRef<HTMLElement | null>(null)
const nameId = useId()
const keyId = useId()
const keyHelpId = useId()
const errorId = useId()

const clients = shallowRef<WireguardClient[] | null>(null)
const loadError = shallowRef<string | null>(null)

const panel = computed(() => props.item?.row.source === 'panel')
const off = computed(() => panel.value && props.item?.row.enabled === false)
const shared = computed(() => props.item?.row.users !== undefined)
const nameOf = (c: WireguardClient) => c.name ?? t('listeners.clients.unnamed')
/** What a button's accessible name calls it: two clients may have one name, or none. */
const called = (c: WireguardClient) => [nameOf(c), ...c.addresses.slice(0, 1)].join(' ')
const idOf = (c: WireguardClient) => ({ key: c.public_key, name: nameOf(c) })
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

// ── Traffic and last seen ──
const now = useNow(1000)
const settings = useSettingsStore()
/** How long a WireGuard session lasts: a client in use shakes hands again within it. */
const SESSION_MS = 180_000
const counted = computed(() => !!props.totals && !off.value)
const activity = computed(() => {
  const out = new Map<string, { connected: boolean; seen: string; down: string; up: string }>()
  for (const p of (counted.value && props.totals) || []) {
    if (p.inbound !== props.item?.controlName) continue
    const at = p.lastHandshake
    const connected = !!at && now.value - Date.parse(at) < SESSION_MS
    const when = at && formatSince(at, now.value, settings.dateFormat)
    out.set(p.publicKey, {
      connected,
      seen: connected ? t('listeners.clients.connected') : !when ? '' : settings.dateFormat === 'relative' ? t('listeners.clients.seenAgo', { ago: when }) : t('listeners.clients.seenAt', { at: when }),
      down: formatBytes(p.download, settings.byteUnits),
      up: formatBytes(p.upload, settings.byteUnits),
    })
  }
  return out
})
const shown = computed(() => clients.value?.map((c) => ({ c, activity: activity.value.get(c.public_key) })))

let seq = 0
async function load() {
  const row = props.item?.row
  const mine = ++seq
  if (!row) return
  try {
    const { listeners } = await hub.clients()
    if (mine !== seq) return
    clients.value = listeners.find((l) => l.source === row.source && (l.id ?? null) === (row.id ?? null) && l.index === row.index)?.clients ?? []
    loadError.value = null
  } catch (e) {
    if (mine === seq) loadError.value = message(e)
  }
}

// ── Rename ──
const renaming = shallowRef<{ key: string; name: string; error: string | null } | null>(null)
const list = shallowRef<HTMLElement | null>(null)
/** Focuses a control of the client's row, once it is there. */
async function focusIn(key: string, test: string) {
  await nextTick()
  const row = [...(list.value?.querySelectorAll<HTMLElement>('[data-key]') ?? [])].find((r) => r.dataset.key === key)
  row?.querySelector<HTMLElement>(`[data-test="${test}"]`)?.focus()
}
function startRename(c: WireguardClient) {
  asked.value = null
  becoming.value = null
  renaming.value = { key: c.public_key, name: c.name ?? '', error: null }
  void focusIn(c.public_key, 'client-rename-name')
}
function endRename() {
  const key = renaming.value?.key
  renaming.value = null
  if (key) void focusIn(key, 'client-rename')
}
async function rename() {
  const r = renaming.value
  if (!r) return
  try {
    await hub.renameClient(r.key, r.name)
    await load()
    if (renaming.value?.key === r.key) endRename()
  } catch (e) {
    if (renaming.value?.key === r.key) renaming.value = { ...renaming.value, error: message(e) }
  }
}

// ── Remove ──
/** The last client, whose removal was asked for. */
const asked = shallowRef<string | null>(null)
function remove(c: WireguardClient) {
  // Users keep a shared listener running.
  if (shared.value || clients.value?.length !== 1) return emit('remove', idOf(c))
  asked.value = c.public_key
  void focusIn(c.public_key, 'client-keep')
}
function keep(c: WireguardClient) {
  asked.value = null
  void focusIn(c.public_key, 'client-remove')
}

// ── Make a user ──
const becoming = shallowRef<{ key: string; busy: boolean; error: string | null } | null>(null)
function askUser(c: WireguardClient) {
  asked.value = null
  becoming.value = { key: c.public_key, busy: false, error: null }
  void focusIn(c.public_key, 'client-user-confirm')
}
function endUser() {
  const key = becoming.value?.key
  becoming.value = null
  if (key) void focusIn(key, 'client-user')
}
async function makeUser() {
  const b = becoming.value
  if (!b || b.busy || !props.makeUser) return
  becoming.value = { ...b, busy: true, error: null }
  const error = await props.makeUser(b.key)
  if (becoming.value?.key !== b.key) return
  if (error !== null) return void (becoming.value = { ...b, busy: false, error })
  becoming.value = null
  await load()
  heading.value?.focus()
}

// ── Add ──
const name = shallowRef('')
const ownKey = shallowRef(false)
const publicKey = shallowRef('')
const addError = shallowRef<string | null>(null)
const adding = shallowRef(false)
/** The field the refusal is about: the key, unless there is none, or the name is missing or another client's. */
const wrong = shallowRef<'key' | 'name' | null>(null)
async function add() {
  const item = props.item
  if (!item?.row.entry || adding.value) return
  adding.value = true
  addError.value = null
  wrong.value = null
  const given = name.value.trim()
  try {
    const out = await hub.prepareClient(item.row.entry, given, ownKey.value ? publicKey.value.trim() : undefined)
    // Closed while the hub worked: the operator gave it up.
    if (props.open && props.item === item) emit('add', { entry: out.entry, key: out.public_key, name: given, config: !ownKey.value })
  } catch (e) {
    addError.value = message(e)
    const taken = clients.value?.some((c) => c.name?.toLowerCase() === given.toLowerCase())
    wrong.value = ownKey.value && given && !taken ? 'key' : 'name'
  } finally {
    adding.value = false
  }
}

function reset() {
  seq++
  clients.value = null
  loadError.value = null
  renaming.value = null
  asked.value = null
  becoming.value = null
  name.value = ''
  ownKey.value = false
  publicKey.value = ''
  addError.value = null
  wrong.value = null
}

watch(
  () => props.open,
  async (open) => {
    await nextTick()
    const el = dialog.value
    if (!el) return
    if (open) {
      reset()
      if (!el.open) {
        if (typeof el.showModal === 'function') el.showModal()
        else el.setAttribute('open', '')
      }
      await nextTick()
      heading.value?.focus()
      void load()
    } else {
      reset()
      if (el.open) {
        if (typeof el.close === 'function') el.close()
        else el.removeAttribute('open')
      }
    }
  },
  { immediate: true },
)
</script>

<template>
  <dialog ref="dialog" class="clients-dialog" aria-labelledby="clients-title" @cancel.prevent="emit('close')" @close="open && emit('close')">
    <div v-if="open" class="clients">
      <h2 id="clients-title" ref="heading" class="clients-title" tabindex="-1">{{ t('listeners.clients.title', { name: item?.label ?? '' }) }}</h2>
      <p v-if="off" class="clients-note" data-test="clients-off">{{ t('listeners.clients.off') }}</p>
      <p v-if="shared" class="clients-note" data-test="clients-shared">{{ t('listeners.clients.shared') }}</p>
      <p v-if="loadError" class="clients-error" role="alert">{{ t('listeners.clients.loadError', { message: loadError }) }}</p>

      <p v-if="clients && !clients.length" class="clients-note" data-test="clients-empty">{{ t('listeners.clients.empty') }}</p>
      <ul v-else-if="clients" ref="list" class="clients-list">
        <li v-for="{ c, activity: a } in shown" :key="c.public_key" class="client" :data-key="c.public_key" data-test="client">
          <form v-if="renaming?.key === c.public_key" class="clients-fields clients-fields--rename" @submit.prevent="rename">
            <input
              :value="renaming.name"
              class="clients-input"
              type="text"
              maxlength="64"
              autocomplete="off"
              :aria-label="t('listeners.clients.name')"
              :aria-invalid="!!renaming.error"
              data-test="client-rename-name"
              @input="renaming = { ...renaming!, name: ($event.target as HTMLInputElement).value }"
              @keydown.esc.prevent.stop="endRename"
            />
            <button type="submit" class="ui-btn ui-btn--small ui-btn--tinted" data-test="client-rename-save">{{ t('listeners.clients.save') }}</button>
            <button type="button" class="ui-btn ui-btn--small" @click="endRename">{{ t('listeners.clients.cancel') }}</button>
            <p v-if="renaming.error" class="clients-error" role="alert">{{ renaming.error }}</p>
          </form>
          <div v-else class="client-head">
            <span class="client-name" :class="{ 'client-name--none': !c.name }" data-test="client-label">{{ nameOf(c) }}</span>
            <code class="client-address">{{ c.addresses.join(', ') }}</code>
          </div>
          <p v-if="a" class="client-activity" data-test="client-activity">
            <span v-if="a.seen" class="client-seen" :class="{ 'client-seen--on': a.connected }">{{ a.seen }}</span>
            <span class="client-traffic">
              <span class="client-down"><span aria-hidden="true">↓</span><span class="visually-hidden">{{ t('listeners.clients.download') }}</span> {{ a.down }}</span>
              <span class="client-up"><span aria-hidden="true">↑</span><span class="visually-hidden">{{ t('listeners.clients.upload') }}</span> {{ a.up }}</span>
            </span>
          </p>
          <p v-else-if="counted" class="client-activity" data-test="client-activity">{{ t('listeners.clients.unseen') }}</p>
          <p v-if="!c.has_config" class="clients-note">{{ t('listeners.clients.noConfig') }}</p>
          <div v-if="asked === c.public_key" class="client-last" data-test="client-last">
            <p class="clients-note" role="alert">{{ off ? t('listeners.clients.lastOff') : t('listeners.clients.last') }}</p>
            <div class="client-actions">
              <button v-if="!off" type="button" class="ui-btn ui-btn--small ui-btn--danger" data-test="client-disable" @click="emit('disable')">{{ t('listeners.clients.disable') }}</button>
              <button type="button" class="ui-btn ui-btn--small" data-test="client-keep" @click="keep(c)">{{ t('listeners.clients.keep') }}</button>
            </div>
          </div>
          <div v-else-if="becoming?.key === c.public_key" class="client-last" data-test="client-become">
            <p class="clients-note">{{ t('listeners.clients.makeUserText') }}</p>
            <p v-if="becoming.error" class="clients-error" role="alert">{{ becoming.error }}</p>
            <div class="client-actions">
              <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :aria-disabled="becoming.busy" data-test="client-user-confirm" @click="makeUser">{{ t('listeners.clients.makeUser') }}</button>
              <button type="button" class="ui-btn ui-btn--small" @click="endUser">{{ t('listeners.clients.cancel') }}</button>
            </div>
          </div>
          <div v-else-if="renaming?.key !== c.public_key" class="client-actions">
            <button
              v-if="c.has_config"
              type="button"
              class="ui-btn ui-btn--small ui-btn--tinted"
              :disabled="off"
              :aria-label="t('listeners.clients.showLabelled', { name: called(c) })"
              data-test="client-show"
              @click="emit('show', idOf(c))"
            >
              {{ t('listeners.clients.show') }}
            </button>
            <button type="button" class="ui-btn ui-btn--small" :aria-label="t('listeners.clients.renameLabelled', { name: called(c) })" data-test="client-rename" @click="startRename(c)">
              {{ t('listeners.clients.rename') }}
            </button>
            <button
              v-if="shared && props.makeUser"
              type="button"
              class="ui-btn ui-btn--small"
              :aria-label="t('listeners.clients.makeUserLabelled', { name: called(c) })"
              data-test="client-user"
              @click="askUser(c)"
            >
              {{ t('listeners.clients.makeUser') }}
            </button>
            <button
              v-if="panel"
              type="button"
              class="ui-btn ui-btn--small ui-btn--danger"
              :aria-label="t('listeners.clients.removeLabelled', { name: called(c) })"
              data-test="client-remove"
              @click="remove(c)"
            >
              {{ t('listeners.clients.remove') }}
            </button>
          </div>
        </li>
      </ul>

      <p v-if="counted && clients?.length" class="clients-note" data-test="clients-counted">{{ t('listeners.clients.counted') }}</p>

      <form v-if="panel" class="clients-add" :aria-label="t('listeners.clients.addTitle')" data-test="clients-add" @submit.prevent="add">
        <label class="clients-label" :for="nameId">{{ t('listeners.clients.name') }}</label>
        <div class="clients-fields">
          <input
            :id="nameId"
            v-model="name"
            class="clients-input"
            type="text"
            maxlength="64"
            autocomplete="off"
            required
            :aria-invalid="wrong === 'name'"
            :aria-describedby="wrong === 'name' ? errorId : undefined"
            data-test="client-name"
          />
          <button type="submit" class="ui-btn ui-btn--tinted" :aria-disabled="adding" data-test="client-add">{{ t('listeners.clients.add') }}</button>
        </div>
        <label class="clients-check">
          <input v-model="ownKey" type="checkbox" data-test="client-own-key" />
          <span>{{ t('listeners.clients.ownKey') }}</span>
        </label>
        <template v-if="ownKey">
          <label class="clients-label" :for="keyId">{{ t('listeners.clients.publicKey') }}</label>
          <input
            :id="keyId"
            v-model="publicKey"
            class="clients-input"
            type="text"
            autocapitalize="off"
            autocomplete="off"
            spellcheck="false"
            required
            :aria-invalid="wrong === 'key'"
            :aria-describedby="wrong === 'key' ? `${errorId} ${keyHelpId}` : keyHelpId"
            data-test="client-key"
          />
          <small :id="keyHelpId" class="clients-note">{{ t('listeners.clients.publicKeyHelp') }}</small>
        </template>
        <p v-if="addError" :id="errorId" class="clients-error" role="alert" data-test="client-error">{{ addError }}</p>
      </form>
      <p v-else class="clients-note">{{ t('listeners.clients.adopt') }}</p>

      <div class="clients-actions">
        <button type="button" class="ui-btn" data-test="clients-close" @click="emit('close')">{{ t('listeners.clients.close') }}</button>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.clients-dialog {
  --btn-bg: var(--bg-elevated);
  margin: auto;
  width: min(92vw, 34rem);
  max-height: 90vh;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-card);
}

.clients-dialog::backdrop {
  background: var(--scrim);
  backdrop-filter: blur(2px);
}

.clients {
  display: flex;
  flex-direction: column;
  gap: 14px;
  --clients-pad: 24px;
  padding: var(--clients-pad);
  padding-bottom: 0;
}

.clients-title {
  font-size: 1.05rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.clients-note {
  margin: 0;
  font-size: 0.78rem;
  line-height: 1.45;
  color: var(--text-muted);
}

.clients-error {
  flex-basis: 100%;
  margin: 0;
  font-size: 0.82rem;
  color: var(--danger);
}

.clients-list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
  border-top: 1px solid var(--border);
}

.client {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 0;
  border-bottom: 1px solid var(--border);
}

.client-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 14px;
  min-width: 0;
}

.client-name {
  font-size: 0.9rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.client-name--none {
  font-weight: 400;
  color: var(--text-muted);
}

.client-address {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.client-activity {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 14px;
  margin: 0;
  font-size: 0.78rem;
  color: var(--text-secondary);
}

.client-seen--on {
  color: var(--accent);
}

.client-seen--on::before {
  content: '';
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-right: 6px;
  border-radius: 50%;
  background: currentColor;
  vertical-align: middle;
}

.client-traffic {
  display: inline-flex;
  gap: 12px;
  margin-left: auto;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.client-down {
  color: var(--accent);
}

.client-up {
  color: var(--warning);
}

.client-last {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.client-actions,
.clients-fields {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.clients-add {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.clients-label {
  font-size: 0.78rem;
  font-weight: 500;
  color: var(--text-secondary);
}

/* The forms' input look (FieldShell's), which only loads inside a form. */
.clients-input {
  flex: 1 1 12rem;
  min-width: 0;
  min-height: 40px;
  padding: 8px 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.82rem;
}

/* In the column of the add form, a basis would be its height. */
.clients-add > .clients-input {
  flex: none;
}

.clients-input[aria-invalid='true'] {
  border-color: var(--danger-border);
}

.clients-check {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  font-size: 0.85rem;
}

/* Pinned to the dialog's bottom edge while the clients above scroll. */
.clients-actions {
  position: sticky;
  bottom: 0;
  display: flex;
  justify-content: flex-end;
  margin: 0 calc(var(--clients-pad) * -1);
  padding: 12px var(--clients-pad);
  border-top: 1px solid var(--border);
  background: var(--bg-surface);
}

@media (max-width: 480px) {
  .clients {
    --clients-pad: 16px;
  }
}

@media (max-width: 768px), (pointer: coarse) {
  .clients-input,
  .clients .ui-btn {
    min-height: 44px;
  }
}

/* Phones: the name on a line of its own, Save and Cancel together under it. */
@media (max-width: 540px) {
  .clients-fields--rename > .clients-input {
    flex-basis: 100%;
  }
}
</style>
