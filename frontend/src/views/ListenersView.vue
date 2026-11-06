<script setup lang="ts">
// The Listeners page (specs/27-protocol-forms.md, "Pages"): every server entry and TUN from
// all three sources, the form for panel rows, presets, Adopt and Edit as YAML. Every change
// goes through the review dialog and the hub's pipeline. Phone: the list, then a full-screen
// form; desk (≥ 1024 px): list and form side by side.
//
// This route is lazy, and with it the forms (ajv included).
import { computed, nextTick, onMounted, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import DataCard from '../components/common/DataCard.vue'
import ReviewDialog from '../components/config/ReviewDialog.vue'
import EntryForm from '../components/forms/EntryForm.vue'
import AddListenerDialog, { type AddedFrom } from '../components/listeners/AddListenerDialog.vue'
import AdoptDialog from '../components/listeners/AdoptDialog.vue'
import ListenerList from '../components/listeners/ListenerList.vue'
import type { ListenerAction, ListenerItem } from '../components/listeners/ListenerRow.vue'
import {
  addressText,
  appendItem,
  controlNames,
  dnsGroups,
  layers,
  namesInUse,
  policyGroups,
  portsInUse,
  rangesInUse,
  renderedBeforeCustom,
  renderManaged,
  renderOrder,
  rowKey,
} from '../components/listeners/listener-info'
import { useConnections } from '../composables/streams'
import { entryDraftKeys, useEntryDraft } from '../composables/useEntryDraft'
import { useHubConfig, type ApplyResponse } from '../composables/useHubConfig'
import { useHubEntries } from '../composables/useHubEntries'
import { useMediaQuery } from '../composables/useMediaQuery'
import { useReviewDialog } from '../composables/useReviewDialog'
import { customItems, cutItem } from '../forms/custom-items'
import type { Generators } from '../forms/registry'
import type { EntryKind } from '../forms/validate'
import { sortKeys, type Schema } from '../lib/schema-walk'
import { useSessionStore } from '../stores/session'
import type { EntryRow, Impact, ManagedEntry } from '../types/hub'

type Obj = Record<string, unknown>

const { t } = useI18n()
const entries = useHubEntries()
const config = useHubConfig()
const session = useSessionStore()
const desk = useMediaQuery('(min-width: 1024px)')
const { state: frame } = useConnections()
const generators: Generators = { generate: (kind, body) => entries.generate(kind, body) }

const schema = shallowRef<object | null>(null)
const schemaError = shallowRef<string | null>(null)

async function reloadAll() {
  await Promise.all([entries.load(), config.load()])
}

onMounted(async () => {
  await Promise.all([
    reloadAll(),
    config.schema().then(
      (s) => (schema.value = s),
      (e: unknown) => (schemaError.value = e instanceof Error ? e.message : String(e)),
    ),
  ])
})

// ── The list ──
const rows = computed<EntryRow[]>(() => entries.view.value?.rows ?? [])
const live = computed(() => entries.view.value?.live ?? null)
const names = computed(() => controlNames(rows.value))
const adoptable = computed(() => session.features.includes('forms-adopt'))
/** The hub takes TUN entries in its forms (stage 2). */
const tunForms = computed(() => session.features.includes('forms-server-all'))
const panelRows = computed(() => rows.value.filter((r) => r.source === 'panel'))

const connectionsByName = computed(() => {
  const out = new Map<string, number>()
  for (const c of frame.value?.connections ?? []) out.set(c.metadata.inboundName, (out.get(c.metadata.inboundName) ?? 0) + 1)
  return out
})

/** One label for a row everywhere: its control name (its `name`, or `inbound-N` while rendered), else `#<id>`. */
function labelFor(r: EntryRow): string {
  const key = rowKey(r)
  if (r.source === 'panel' && r.enabled === false && !r.entry?.name) return `#${r.id}`
  return names.value.get(key) ?? (r.source === 'panel' ? `#${r.id}` : r.name ?? `#${r.index + 1}`)
}
const labelOf = (key: string) => {
  const r = rows.value.find((x) => rowKey(x) === key)
  return r ? labelFor(r) : ''
}

const items = computed<ListenerItem[]>(() =>
  renderOrder(rows.value)
    .filter((r) => r.kind === 'server' || r.kind === 'tun' || r.kind === 'unknown')
    .map((r) => {
      const key = rowKey(r)
      const label = labelFor(r)
      const at = panelRows.value.indexOf(r)
      return {
        key,
        row: r,
        label,
        named: typeof r.entry?.name === 'string' && r.entry.name !== '',
        layers: layers(r.entry),
        address: addressText(r.entry),
        connections: connectionsByName.value.get(label) ?? 0,
        canUp: at > 0,
        canDown: at >= 0 && at < panelRows.value.length - 1,
      }
    }),
)

/** The live revision's managed rows, the base of every preview. */
const managed = computed<ManagedEntry[]>(() => config.view.value?.managed ?? [])
const custom = computed(() => config.view.value?.custom_yaml ?? '')
const preview = (rowsAfter: ManagedEntry[], customAfter = custom.value) => renderManaged(rowsAfter) + customAfter

// ── The form ──
interface Editing {
  key: string
  id: number | null
  fresh: boolean
  /** The entry the form opened from (null for a new one): a draft is saved only once it differs. */
  original: Obj | null
  /** What a row's draft records as its base: the row as it was when the form opened. */
  base: { live: number | null; entry: Obj } | null
  certificate: boolean
  noteKey?: string
  /** A listener or a TUN: which form, and which schema the entry's keys are sorted by. */
  kind: EntryKind
}
/** A row draft: the operator's entry, and the row it was made from. A new listener's has no base. */
interface StoredDraft {
  base: { live: number | null; entry: Obj } | null
  entry: Obj
}
const editing = shallowRef<Editing | null>(null)
const formValue = shallowRef<Obj>({})
const formKey = shallowRef(0)
const form = shallowRef<InstanceType<typeof EntryForm> | null>(null)
const formHeading = shallowRef<HTMLElement | null>(null)
const listCard = shallowRef<{ $el: HTMLElement } | null>(null)
/** A 412: the revision that won, and whether it changed this row too. The form keeps the operator's values. */
const stale = shallowRef<{ live: number | null; rowChanged: boolean } | null>(null)
const refused = shallowRef<string[]>([])
const draftRestored = shallowRef(false)
/** A row draft made from an older version of the row: offered, not applied. */
const conflict = shallowRef<StoredDraft | null>(null)
/** The control that opened the form, to return focus to when it closes. */
let opener: HTMLElement | null = null

const owner = computed(() => session.username ?? '')
const draftFor = (key: string) => useEntryDraft(key, owner.value)
const draftKeyOf = (e: Editing) => (e.id === null ? 'new' : String(e.id))

function readDraft(key: string): StoredDraft | null {
  const raw = draftFor(key).load()
  return raw && raw.entry && typeof raw.entry === 'object' && !Array.isArray(raw.entry) ? (raw as unknown as StoredDraft) : null
}
const newDraft = shallowRef<Obj | null>(null)
watch(owner, () => (newDraft.value = readDraft('new')?.entry ?? null), { immediate: true })

// Drafts of rows that are gone hold secrets for nothing: drop them whenever the list loads.
watch(
  () => entries.view.value,
  (v) => {
    if (!v) return
    const ids = new Set(v.rows.filter((r) => r.source === 'panel').map((r) => String(r.id)))
    for (const key of entryDraftKeys(owner.value)) {
      if (key !== 'new' && !ids.has(key)) draftFor(key).clear()
      // Reading drops a draft past its 24 hours.
      else draftFor(key).load()
    }
  },
)

const editedName = computed(() => (typeof formValue.value.name === 'string' && formValue.value.name ? formValue.value.name : null))

watch(formValue, (v) => {
  const e = editing.value
  // While a conflicting draft waits for the operator's choice, the stored one stays as it is.
  if (!e || conflict.value) return
  const d = draftFor(draftKeyOf(e))
  if (e.original && JSON.stringify(v) === JSON.stringify(e.original)) d.clear()
  else d.save({ base: e.base, entry: v } satisfies StoredDraft)
  if (e.id === null) newDraft.value = v
})

async function openForm(next: Editing, value: Obj, from?: HTMLElement | null) {
  const active = document.activeElement
  if (!editing.value) opener = from ?? (active instanceof HTMLElement && active !== document.body ? active : null)
  editing.value = next
  formValue.value = value
  formKey.value++
  stale.value = null
  refused.value = []
  await nextTick()
  // Below 1024 px the list hides, and with it the button that had focus.
  formHeading.value?.scrollIntoView?.({ block: 'start' })
  formHeading.value?.focus()
  // A preset without a certificate opens with the identity flagged and focused.
  if (next.certificate) form.value?.submit()
}

function openNew(entry: Obj, from: AddedFrom) {
  addOpen.value = false
  draftRestored.value = false
  conflict.value = null
  void openForm(
    { key: 'new', id: null, fresh: true, original: null, base: null, certificate: from.certificate, noteKey: from.noteKey, kind: from.kind ?? 'server' },
    entry,
    addButton.value,
  )
}

/** A new entry's draft holds only the entry: a TUN is the one with a device, as the hub reads it (managed.rs entry_kind). */
const draftKind = (entry: Obj): EntryKind => ('device_name' in entry || 'device_fd' in entry) && !('protocol' in entry) ? 'tun' : 'server'

function resumeNew() {
  if (!newDraft.value) return
  draftRestored.value = true
  conflict.value = null
  void openForm({ key: 'new', id: null, fresh: true, original: null, base: null, certificate: false, kind: draftKind(newDraft.value) }, newDraft.value)
}

function discardNew() {
  draftFor('new').clear()
  newDraft.value = null
}

function openRow(r: EntryRow) {
  if (r.source !== 'panel' || r.id === undefined || !r.entry) return
  const saved = readDraft(String(r.id))
  const current = JSON.stringify(r.entry)
  const same = saved !== null && JSON.stringify(saved.base?.entry ?? null) === current
  draftRestored.value = same
  // Someone changed the row since the draft was made: offer it, don't apply it.
  conflict.value = saved && !same ? saved : null
  void openForm(
    { key: rowKey(r), id: r.id, fresh: false, original: r.entry, base: { live: live.value, entry: r.entry }, certificate: false, kind: r.kind === 'tun' ? 'tun' : 'server' },
    same ? saved.entry : r.entry,
  )
}

function useConflictDraft() {
  const d = conflict.value
  const e = editing.value
  if (!d || !e) return
  conflict.value = null
  draftRestored.value = true
  // Its base is now the row as it is: the operator chose their values over the change.
  formValue.value = d.entry
  formKey.value++
}

function dropConflictDraft() {
  const e = editing.value
  conflict.value = null
  if (e) draftFor(draftKeyOf(e)).clear()
}

/** Set while a modal is still open over the page: focus goes back once it closes. */
let focusAfterDialog = false

async function returnFocus() {
  if (review.open.value) {
    // An unconfirmed save keeps the dialog open on its outcome; the opener sits behind it.
    focusAfterDialog = true
    return
  }
  await nextTick()
  const back = opener
  opener = null
  if (back?.isConnected && !(back as HTMLButtonElement).disabled) {
    back.focus()
    return
  }
  const heading = listCard.value?.$el.querySelector<HTMLElement>('.card-title')
  if (heading) {
    heading.tabIndex = -1
    heading.focus()
  }
}

function closeForm() {
  editing.value = null
  stale.value = null
  refused.value = []
  conflict.value = null
  void returnFocus()
}

function discard() {
  const e = editing.value
  if (e) draftFor(draftKeyOf(e)).clear()
  if (e?.id === null) newDraft.value = null
  closeForm()
}

/** Who a conflicting draft was written for, and who the row is now. */
const conflictNames = computed(() => {
  const d = conflict.value
  const e = editing.value
  if (!d || !e) return null
  const was = d.base?.entry?.name
  return { draft: typeof was === 'string' && was ? was : `#${e.id}`, current: labelOf(e.key) }
})

const existingNames = computed(() => namesInUse(rows.value, editing.value?.key))
const usedPorts = computed(() => portsInUse(rows.value, editing.value?.key))
/** For a new listener: every port and range in use, the controller's included. */
const allRanges = computed(() => rangesInUse(rows.value))
const ruleGroups = computed(() => policyGroups(rows.value))
const dnsGroupNames = computed(() => dnsGroups(rows.value))
const tunDevices = computed(() => rows.value.flatMap((r) => (r.kind === 'tun' && typeof r.entry?.device_name === 'string' ? [r.entry.device_name] : [])))
const formTitle = computed(() =>
  editing.value?.id === null ? t('listeners.form.new') : t('listeners.form.edit', { name: editedName.value ?? labelOf(editing.value?.key ?? '') }),
)

// ── Review and apply ──
type Kind = 'form' | 'row' | 'adopt'
interface Pending {
  kind: Kind
  title: string
  base: string
  next: string
  run(message: string): Promise<ApplyResponse>
  /** After a 200 or 202. */
  done?(): void | Promise<void>
}
const review = useReviewDialog()
watch(
  () => review.open.value,
  (open) => {
    if (!open && focusAfterDialog) {
      focusAfterDialog = false
      void returnFocus()
    }
  },
)
const pending = shallowRef<Pending | null>(null)
const impact = shallowRef<Impact | null>(null)
const adoptInfo = shallowRef<{ first: boolean; rename: { before: string; after: string } | null }>({ first: false, rename: null })
const starting = shallowRef(false)

function ask(p: Pending, withImpact: Impact | null = null) {
  pending.value = p
  impact.value = withImpact
  review.show()
}

async function confirm(message: string) {
  const p = pending.value
  if (!p) return
  const res = await review.submit(() => p.run(message), 'reloading')
  // Every hub answer moves or confirms the live state; the composable reloaded the entries.
  await config.load()
  if (!res) return
  if (p.kind === 'form' && (res.status === 412 || res.status === 422)) {
    // The form stays open with the operator's values; the banner says why.
    review.close()
    if (res.status === 412) {
      // The composable reloaded the entries: did the revision that won touch this row too?
      const e = editing.value
      const now = e?.id != null ? rows.value.find((r) => r.source === 'panel' && r.id === e.id) : undefined
      const rowChanged = !!e && e.id !== null && JSON.stringify(now?.entry ?? null) !== JSON.stringify(e.original)
      stale.value = { live: res.live ?? null, rowChanged }
    }
    else refused.value = res.problems?.length ? res.problems.map((x) => x.message) : [res.message ?? '']
    return
  }
  if (res.status === 200 || res.status === 202) {
    if (res.status === 200) review.close()
    await p.done?.()
  }
}

async function loadLive() {
  review.close()
  await reloadAll()
}

const sorted = (entry: Obj, kind: EntryKind) =>
  schema.value ? (sortKeys(entry, { $ref: `#/$defs/${kind === 'tun' ? 'tunEntry' : 'serverEntry'}` }, schema.value as Schema) as Obj) : entry

async function save() {
  const e = editing.value
  // A conflicting draft waits for the operator's choice first.
  if (!e || !form.value || starting.value || conflict.value) return
  // Gate on every problem the form knows, not only the ones on screen.
  if (form.value.submit().length) return
  const entry = sorted(formValue.value, e.kind)
  const label = editedName.value ?? (e.id === null ? '' : labelOf(e.key))
  starting.value = true
  refused.value = []
  let found: Impact | null = null
  try {
    const result = await entries.check(entry, e.id ?? undefined)
    if (!result.ok) {
      refused.value = result.problems.map((p) => p.message)
      return
    }
    found = result.impact
  } catch {
    // No impact to show; the hub checks again when it applies.
  } finally {
    starting.value = false
  }
  const before = managed.value
  const after =
    e.id === null
      ? [...before, { id: before.reduce((m, r) => Math.max(m, r.id), 0) + 1, enabled: true, note: '', entry }]
      : before.map((r) => (r.id === e.id ? { ...r, entry } : r))
  const finish = () => {
    draftFor(draftKeyOf(e)).clear()
    if (e.id === null) newDraft.value = null
    closeForm()
  }
  ask(
    {
      kind: 'form',
      title: e.id === null ? t('listeners.review.add', { name: label }) : t('listeners.review.save', { name: label }),
      base: preview(before),
      next: preview(after),
      run: (message) => (e.id === null ? entries.add(entry, { message: message || undefined }) : entries.replace(e.id, entry, { message: message || undefined })),
      done: finish,
    },
    found,
  )
}

function rowAction(action: ListenerAction, item: ListenerItem) {
  const r = item.row
  if (action === 'edit') return openRow(r)
  if (action === 'adopt') return startAdopt(item)
  const id = r.id
  if (id === undefined || !r.entry) return
  const before = managed.value
  const name = item.label
  const at = before.findIndex((m) => m.id === id)
  switch (action) {
    case 'toggle': {
      const enabled = r.enabled === false
      const after = before.map((m) => (m.id === id ? { ...m, enabled } : m))
      return ask({
        kind: 'row',
        title: t(enabled ? 'listeners.review.enable' : 'listeners.review.disable', { name }),
        base: preview(before),
        next: preview(after),
        run: (message) => entries.replace(id, r.entry!, { enabled, message: message || undefined }),
      })
    }
    case 'up':
    case 'down': {
      const position = at + (action === 'up' ? -1 : 1)
      const after = [...before]
      const [moved] = after.splice(at, 1)
      after.splice(position, 0, moved)
      return ask({
        kind: 'row',
        title: t('listeners.review.move', { name }),
        base: preview(before),
        next: preview(after),
        run: (message) => entries.move(id, position, message || undefined),
      })
    }
    case 'delete':
      return ask({
        kind: 'row',
        title: t('listeners.review.delete', { name }),
        base: preview(before),
        next: preview(before.filter((m) => m.id !== id)),
        run: (message) => entries.remove(id, message || undefined),
        done: () => {
          if (editing.value?.id === id) closeForm()
        },
      })
    case 'toYaml':
      return ask({
        kind: 'row',
        title: t('listeners.review.toYaml', { name }),
        base: preview(before),
        next: preview(
          before.filter((m) => m.id !== id),
          appendItem(custom.value, r.entry),
        ),
        run: (message) => entries.toYaml(id, message || undefined),
        done: () => {
          if (editing.value?.id === id) closeForm()
        },
      })
  }
}

async function startAdopt(item: ListenerItem) {
  const r = item.row
  if (r.source !== 'custom' || !r.entry) return
  // Preview against what the hub holds now, the list included, so both come from one state.
  await reloadAll()
  const cut = cutItem(custom.value, r.index)
  if (cut === null) return
  const nextId = managed.value.reduce((m, x) => Math.max(m, x.id), 0) + 1
  const after = [...managed.value, { id: nextId, enabled: true, note: '', entry: r.entry }]
  const position = renderedBeforeCustom(rows.value) + 1
  adoptInfo.value = {
    first: r.index === 0 && customItems(custom.value).length > 0,
    rename: item.named ? null : { before: item.label, after: `inbound-${position}` },
  }
  const unnamed = !item.named
  ask({
    kind: 'adopt',
    title: t('listeners.review.adopt', { name: item.label }),
    base: preview(managed.value),
    next: preview(after, cut),
    run: (message) => entries.adopt(r.index, message || undefined),
    done: () => {
      // Its form opens next for an unnamed listener, so the operator can give it a stable name.
      const adopted = rows.value.filter((x) => x.source === 'panel').at(-1)
      if (unnamed && adopted) openRow(adopted)
    },
  })
}

// ── Add ──
const addOpen = shallowRef(false)
const addButton = shallowRef<HTMLButtonElement | null>(null)

const showList = computed(() => desk.value || !editing.value)
const busy = computed(() => review.phase.value === 'reloading' || starting.value)
</script>

<template>
  <div class="listeners-view">
    <!-- Always in the page, so the announcement is heard when the text changes. -->
    <p class="sr-live" role="status" aria-live="polite">{{ editing && draftRestored ? t('listeners.form.draftRestored') : '' }}</p>
    <header class="page-header">
      <div>
        <h1 class="page-title">{{ t('listeners.title') }}</h1>
        <p class="page-subtitle">{{ t('listeners.subtitle') }}</p>
      </div>
    </header>

    <p v-if="entries.error.value" class="error-banner" role="alert">{{ t('listeners.loadError', { message: entries.error.value.message }) }}</p>

    <div class="listeners-grid" :class="{ 'listeners-grid--split': desk && editing }">
      <DataCard v-show="showList" ref="listCard" class="list-card" :title="t('listeners.listLabel')">
        <template #header-actions>
          <button ref="addButton" type="button" class="ui-btn ui-btn--tinted ui-btn--small" :disabled="!schema" data-test="add-listener" @click="addOpen = true">
            {{ t('listeners.add') }}
          </button>
        </template>
        <div v-if="newDraft && editing?.id !== null" class="draft-note" data-test="new-draft">
          <p class="draft-text">{{ t('listeners.draft.found') }}</p>
          <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="!schema" @click="resumeNew">{{ t('listeners.draft.resume') }}</button>
          <button type="button" class="ui-btn ui-btn--small ui-btn--danger" @click="discardNew">{{ t('listeners.draft.discard') }}</button>
        </div>
        <ListenerList :items="items" :selected="editing?.key ?? null" :adoptable="adoptable" :tun-forms="tunForms" :busy="busy || !schema" @action="rowAction" />
      </DataCard>

      <section v-if="editing && schema" class="form-pane" :aria-labelledby="'listener-form-title'" data-test="listener-form">
        <div class="form-head">
          <h2 id="listener-form-title" ref="formHeading" class="form-title" tabindex="-1">{{ formTitle }}</h2>
          <div class="form-actions">
            <button type="button" class="ui-btn" data-test="form-close" @click="closeForm">{{ t('listeners.form.close') }}</button>
            <button type="button" class="ui-btn ui-btn--danger" data-test="form-discard" @click="discard">{{ t('listeners.form.discard') }}</button>
            <button type="button" class="ui-btn ui-btn--tinted" :disabled="busy || !!conflict" data-test="form-save" @click="save">{{ t('listeners.form.save') }}</button>
          </div>
        </div>

        <p v-if="stale" class="form-banner form-banner--warn" role="alert" data-test="form-stale">
          <span>{{ stale.rowChanged ? `${t('listeners.form.stale', { id: stale.live ?? '?' })} ${t('listeners.form.staleRow')}` : t('listeners.form.stale', { id: stale.live ?? '?' }) }}</span>
          <button type="button" class="ui-btn ui-btn--small" data-test="form-reload" @click="reloadAll">{{ t('listeners.form.reload') }}</button>
        </p>
        <div v-if="refused.length" class="form-banner form-banner--danger" role="alert" data-test="form-refused">
          <p>{{ t('listeners.form.refused') }}</p>
          <ul class="form-refused">
            <li v-for="(m, i) in refused" :key="i">{{ m }}</li>
          </ul>
        </div>
        <p v-if="draftRestored" class="form-banner" data-test="form-draft">{{ t('listeners.form.draftRestored') }}</p>
        <div v-if="conflict" id="form-draft-conflict" class="form-banner form-banner--warn" role="alert" data-test="form-draft-conflict">
          <span>{{ t('listeners.form.draftConflict', conflictNames ?? { draft: '', current: '' }) }} {{ t('listeners.form.draftChoose') }}</span>
          <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" data-test="use-draft" @click="useConflictDraft">{{ t('listeners.form.useDraft') }}</button>
          <button type="button" class="ui-btn ui-btn--small ui-btn--danger" data-test="drop-draft" @click="dropConflictDraft">{{ t('listeners.form.dropDraft') }}</button>
        </div>
        <p v-if="editing.certificate" class="form-banner" data-test="form-certificate">{{ t('listeners.form.certificate') }}</p>
        <p v-if="editing.noteKey" class="form-banner" data-test="form-preset-note">{{ t(editing.noteKey) }}</p>

        <div
          data-test="form-body"
          :inert="conflict ? true : undefined"
          :aria-describedby="conflict ? 'form-draft-conflict' : undefined"
          :class="{ 'form-body--held': conflict }"
        >
        <EntryForm
          :key="formKey"
          ref="form"
          v-model="formValue"
          :schema="schema"
          side="server"
          :existing-names="existingNames"
          :used-ports="usedPorts"
          :rule-groups="ruleGroups"
          :dns-groups="dnsGroupNames"
          :kind="editing.kind"
          :fresh="editing.fresh"
        />
        </div>
        <!-- A long form's end: Save again, so it isn't a scroll back to the top away. -->
        <div class="form-foot">
          <button type="button" class="ui-btn ui-btn--tinted" :disabled="busy || !!conflict" data-test="form-save-end" @click="save">{{ t('listeners.form.save') }}</button>
        </div>
      </section>
    </div>

    <AddListenerDialog
      :open="addOpen"
      :generators="generators"
      :rule-groups="ruleGroups"
      :used-ports="allRanges"
      :existing-names="namesInUse(rows)"
      :tun-forms="tunForms"
      :tun-devices="tunDevices"
      @create="openNew"
      @close="addOpen = false"
    />

    <!-- Both stay mounted: a dialog mounted already open never runs showModal. -->
    <AdoptDialog
      :open="review.open.value && pending?.kind === 'adopt'"
      :title="pending?.title ?? ''"
      :base="pending?.base ?? ''"
      :next="pending?.next ?? ''"
      :phase="review.phase.value"
      :outcome="review.outcome.value"
      :error="review.error.value"
      :error-kind="review.errorKind.value"
      :first="adoptInfo.first"
      :rename="adoptInfo.rename"
      @confirm="confirm"
      @close="review.close()"
      @load-live="loadLive"
    />
    <ReviewDialog
      :open="review.open.value && pending?.kind !== 'adopt'"
      :title="pending?.title ?? null"
      :base="pending?.base ?? ''"
      :next="pending?.next ?? ''"
      :impact="impact"
      mode="apply"
      :phase="review.phase.value"
      :outcome="review.outcome.value"
      :error="review.error.value"
      :error-kind="review.errorKind.value"
      @confirm="confirm"
      @close="review.close()"
      @load-live="loadLive"
    />
  </div>
</template>

<style scoped>
.listeners-view {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.sr-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.listeners-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  align-items: start;
  min-width: 0;
}

.listeners-grid--split {
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
}

.list-card {
  min-width: 0;
}

.draft-note {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.draft-text {
  flex: 1 1 12rem;
  margin: 0;
  font-size: 0.82rem;
  color: var(--text-secondary);
}

.form-pane {
  --btn-bg: var(--bg-elevated);
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  padding: 18px 24px 24px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow-card);
}

.form-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.form-title {
  font-size: 1rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.form-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.form-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-size: 0.82rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.form-banner--warn {
  border-color: var(--warning);
  color: var(--text-primary);
}

.form-banner--danger {
  flex-direction: column;
  align-items: stretch;
  background: var(--danger-tint);
  border-color: var(--danger-border);
  color: var(--danger);
}

.form-foot {
  display: flex;
  justify-content: flex-end;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}

.form-body--held {
  opacity: 0.6;
}

.form-refused {
  margin: 0;
  padding-left: 1.1rem;
  overflow-wrap: anywhere;
}

@media (max-width: 480px) {
  .form-pane {
    padding: 12px;
  }
}
</style>
