<script setup lang="ts">
// The Exits page (specs/27-protocol-forms.md, "Stage 3"): every client group from all three
// sources, the group form for panel rows, Adopt and Edit as YAML. A row shows its members, the
// controller's live pick and the entries that use it. Deleting, disabling or renaming a group in
// use warns with those entries: shoes refuses the change while they name it. A rename's warning
// stays in the form pane beside the hub's refusal. Every change goes through the review dialog
// and the hub's pipeline.
// Phone: the list, then a full-screen form; desk (≥ 1024 px): list and form side by side. The
// form, drafts, review and row actions are the entries page's (useEntriesPage).
//
// This route is lazy, and with it the forms (ajv included).
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { RouteLocationRaw } from 'vue-router'
import DataCard from '../components/common/DataCard.vue'
import ReviewDialog from '../components/config/ReviewDialog.vue'
import EntryStaleBanner from '../components/config/EntryStaleBanner.vue'
import EntryApplyStatus from '../components/config/EntryApplyStatus.vue'
import AddExitDialog from '../components/exits/AddExitDialog.vue'
import ExitList from '../components/exits/ExitList.vue'
import ExitWarning, { type ExitWarningInfo } from '../components/exits/ExitWarning.vue'
import type { ExitItem, UseRef } from '../components/exits/ExitRow.vue'
import { clientGroups, inSelector, memberLine, membersOf, usedBy } from '../components/exits/exit-info'
import EntryForm from '../components/forms/EntryForm.vue'
import AdoptDialog from '../components/listeners/AdoptDialog.vue'
import { pemHolds, pemNames } from '../components/certificates/certificate-info'
import { namesInUse, renderOrder, rowKey, useLabel } from '../components/listeners/listener-info'
import type { EntryAction } from '../composables/useEntriesPage'
import { useEntriesPage } from '../composables/useEntriesPage'
import { useMediaQuery } from '../composables/useMediaQuery'
import { useProxies } from '../composables/useProxies'
import { useSessionStore } from '../stores/session'
import type { Message } from '../forms/wireguard-conf'
import type { EntryRow } from '../types/hub'
import { isRelay } from '../types/api'
import { formatMs } from '../utils/format'

type Obj = Record<string, unknown>

const { t } = useI18n()
const session = useSessionStore()
const desk = useMediaQuery('(min-width: 1024px)')
const { proxies } = useProxies()

const {
  entries,
  schema,
  reloadAll,
  loadLive,
  allRows,
  rows,
  labelOf,
  editing,
  formValue,
  formKey,
  stale,
  refused,
  draftRestored,
  editedName,
  openNew: openEntry,
  closeForm,
  discard,
  newDraft,
  resumeNew,
  discardNew,
  conflict,
  conflictNames,
  useConflictDraft,
  dropConflictDraft,
  review,
  status,
  unchanged,
  dismissStatus,
  pending,
  impact,
  adoptInfo,
  busy,
  confirm,
  save,
  rowAction,
  hasDraft,
} = useEntriesPage({ page: 'exits', kinds: ['client_group'], noun: () => t('exits.noun'), label: labelFor })

/** A group's label everywhere: its name, else `#<id>` or its position. */
function labelFor(r: EntryRow): string {
  const name = r.entry?.client_group
  if (typeof name === 'string' && name) return name
  return r.source === 'panel' ? `#${r.id}` : r.name ?? `#${r.index + 1}`
}

// ── The list ──
const adoptable = computed(() => session.features.includes('forms-adopt'))
const panelRows = computed(() => rows.value.filter((r) => r.source === 'panel'))
const groups = computed(() => clientGroups(allRows.value))

// shoes 0.3.7's group types (groups.rs:217-233); an unknown one, `fallback` included, shows as written.
const TYPE_KEYS: Record<string, string> = { 'round-robin': 'exits.type.roundRobin', selector: 'exits.type.selector', 'url-test': 'exits.type.urlTest' }
const typeLabel = (entry: Obj | null) => {
  const type = typeof entry?.type === 'string' ? entry.type : 'round-robin'
  return TYPE_KEYS[type] ? t(TYPE_KEYS[type]) : type
}

const USE_KEYS: Record<string, string> = { server: 'server', tun: 'tun', client_group: 'clientGroup', rule_group: 'ruleGroup', dns_group: 'dnsGroup' }

/** Where to change it: a listener on the Listeners page, a custom entry in the editor; main.yaml is read-only. */
function useLink(r: EntryRow): RouteLocationRaw | null {
  if (r.source === 'main') return null
  if (r.source === 'custom') return { name: 'config' }
  return r.kind === 'server' || r.kind === 'tun' ? { name: 'listeners' } : null
}

const usesOf = (name: string): UseRef[] =>
  usedBy(allRows.value, name).map((r) => ({
    key: rowKey(r),
    text: t(`exits.usedBy.${USE_KEYS[r.kind] ?? 'other'}`, { name: useLabel(r) }),
    source: r.source,
    to: useLink(r),
  }))

/** The controller's choice for a group: a selector's or a URL test's (with its delay). shoes 0.3.7 has no Fallback (dto.rs). */
function pickOf(name: string): ExitItem['pick'] {
  const p = proxies.value?.[name] as (Obj & { type?: string; now?: unknown; history?: { delay: number }[] }) | undefined
  if (!p || typeof p.now !== 'string' || !p.now) return null
  const now = p.now
  // A multi-hop member is a Relay node (shoes 0.3.7): show its hops after its name.
  const picked = proxies.value?.[now]
  const label = isRelay(picked) ? t('exits.pick.chain', { name: now, hops: picked.all.join(' → ') }) : now
  let keypath: string
  let shown = label
  if (p.type === 'Selector') keypath = 'exits.pick.selector'
  else if (p.type === 'URLTest') {
    keypath = 'exits.pick.urlTest'
    const delay = picked?.history.at(-1)?.delay ?? p.history?.at(-1)?.delay
    if (delay) shown = t('exits.pick.delay', { name: label, delay: formatMs(delay) })
  } else return null
  return { keypath, name: shown, link: `/proxies#proxy-${encodeURIComponent(name)}`, linkLabel: t('exits.pick.link', { name }) }
}

const items = computed<ExitItem[]>(() =>
  renderOrder(rows.value).map((r) => {
    const label = labelFor(r)
    const at = panelRows.value.indexOf(r)
    const named = typeof r.entry?.client_group === 'string' && r.entry.client_group !== ''
    return {
      key: rowKey(r),
      row: r,
      draft: hasDraft(r),
      label,
      named,
      typeLabel: typeLabel(r.entry),
      members: membersOf(r.entry).map(memberLine),
      pick: named ? pickOf(label) : null,
      usedBy: named ? usesOf(label) : [],
      canUp: at > 0,
      canDown: at >= 0 && at < panelRows.value.length - 1,
    }
  }),
)

// ── Warnings: a group in use, before it's deleted, disabled or renamed ──
// A row action's shows in the review dialog. A rename's shows in the form pane, since the hub's
// check refuses a rename while other entries name the group and the dialog never opens then.
const rowWarning = shallowRef<ExitWarningInfo | null>(null)
const renameWarning = shallowRef<ExitWarningInfo | null>(null)
const reviewWarning = computed(() => (pending.value?.kind === 'form' ? renameWarning.value : rowWarning.value))
// Another entry opened in the form: its own save decides.
watch(formKey, () => (renameWarning.value = null))

function onRowAction(action: EntryAction, item: ExitItem) {
  rowWarning.value = null
  const off = action === 'toggle' && item.row.enabled !== false
  if ((action === 'delete' || off) && item.usedBy.length) {
    rowWarning.value = {
      text: t(action === 'delete' ? 'exits.warn.delete' : 'exits.warn.disable', { name: item.label }),
      uses: item.usedBy,
      selector: false,
      ack: t('config.review.inUseAck', { name: item.label, n: item.usedBy.length }, item.usedBy.length),
    }
  }
  void rowAction(action, item)
}

function onSave() {
  renameWarning.value = null
  const original = editing.value?.original
  const before = original?.client_group
  const after = editedName.value
  if (original && typeof before === 'string' && before && after && after !== before) {
    const uses = usesOf(before)
    const selector = inSelector(groups.value, before, original)
    if (uses.length || selector) renameWarning.value = { text: uses.length ? t('exits.warn.rename', { before, after }) : '', uses, selector }
  }
  void save()
}

// ── The form ──
const existingNames = computed(() => namesInUse(allRows.value, editing.value?.key))
/** Every other group, from every source: the form's reference picker and its checks. */
const formGroups = computed(() => clientGroups(allRows.value.filter((r) => rowKey(r) !== editing.value?.key)))
/** Every PEM's name from every source: offered in a client's mTLS certificate and key. */
const formPems = computed(() => pemNames(allRows.value))
const formPemHolds = computed(() => pemHolds(allRows.value))
const formTitle = computed(() =>
  editing.value?.id === null ? t('exits.form.new') : t('exits.form.edit', { name: editedName.value ?? labelOf(editing.value?.key ?? '') }),
)

// ── Add ──
const addOpen = shallowRef(false)
const addButton = shallowRef<HTMLButtonElement | null>(null)

function openNew(entry: Obj, notes?: Message[]) {
  addOpen.value = false
  openEntry(entry, { certificate: false, kind: 'client_group', notes }, addButton.value)
}

const showList = computed(() => desk.value || !editing.value)
</script>

<template>
  <div class="exits-view">
    <!-- Always in the page, so the announcement is heard when the text changes. -->
    <p class="sr-live" role="status" aria-live="polite">{{ editing && draftRestored ? t('listeners.form.draftRestored') : '' }}</p>
    <header class="page-header">
      <div>
        <h1 class="page-title">{{ t('exits.title') }}</h1>
        <p class="page-subtitle">{{ t('exits.subtitle') }}</p>
      </div>
    </header>

    <EntryApplyStatus :outcome="status" :unchanged="unchanged" @dismiss="dismissStatus" />

    <p v-if="entries.error.value" class="error-banner" role="alert">{{ t('exits.loadError', { message: entries.error.value.message }) }}</p>

    <div class="exits-grid" :class="{ 'exits-grid--split': desk && editing }">
      <DataCard v-show="showList" ref="listCard" class="list-card" :title="t('exits.listLabel')">
        <template #header-actions>
          <button ref="addButton" type="button" class="ui-btn ui-btn--tinted ui-btn--small" :disabled="!schema" data-test="add-exit" @click="addOpen = true">
            {{ t('exits.add') }}
          </button>
        </template>
        <div v-if="newDraft && editing?.id !== null" class="draft-note" data-test="new-draft">
          <p class="draft-text">{{ t('exits.draft.found') }}</p>
          <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="!schema" @click="resumeNew">{{ t('exits.draft.resume') }}</button>
          <button type="button" class="ui-btn ui-btn--small ui-btn--danger" @click="discardNew">{{ t('exits.draft.discard') }}</button>
        </div>
        <ExitList :items="items" :selected="editing?.key ?? null" :adoptable="adoptable" :busy="busy || !schema" @action="onRowAction" />
      </DataCard>

      <section v-if="editing && schema" class="form-pane" aria-labelledby="exit-form-title" data-test="exit-form">
        <div class="form-head">
          <h2 id="exit-form-title" ref="formHeading" class="form-title" tabindex="-1">{{ formTitle }}</h2>
          <div class="form-actions">
            <button type="button" class="ui-btn" data-test="form-close" @click="closeForm">{{ t('listeners.form.close') }}</button>
            <button type="button" class="ui-btn ui-btn--danger" data-test="form-discard" @click="discard">{{ t('listeners.form.discard') }}</button>
            <button ref="formSave" type="button" class="ui-btn ui-btn--tinted" :disabled="busy || !!conflict" data-test="form-save" @click="onSave">{{ t('listeners.form.save') }}</button>
          </div>
        </div>

        <EntryStaleBanner v-if="stale" :live="stale.live" :row-changed="stale.rowChanged" @reload="reloadAll" />
        <div v-if="refused.length" class="form-banner form-banner--danger" role="alert" data-test="form-refused">
          <p>{{ t('listeners.form.refused') }}</p>
          <ul class="form-refused">
            <li v-for="(m, i) in refused" :key="i">{{ m }}</li>
          </ul>
        </div>
        <ExitWarning v-if="renameWarning" :warning="renameWarning" data-test="form-rename-warning" />
        <p v-if="draftRestored" class="form-banner" data-test="form-draft">{{ t('listeners.form.draftRestored') }}</p>
        <div v-if="conflict" id="exit-draft-conflict" class="form-banner form-banner--warn" role="alert" data-test="form-draft-conflict">
          <span>{{ t('listeners.form.draftConflict', conflictNames ?? { draft: '', current: '' }) }} {{ t('listeners.form.draftChoose') }}</span>
          <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" data-test="use-draft" @click="useConflictDraft">{{ t('listeners.form.useDraft') }}</button>
          <button type="button" class="ui-btn ui-btn--small ui-btn--danger" data-test="drop-draft" @click="dropConflictDraft">{{ t('listeners.form.dropDraft') }}</button>
        </div>
        <div v-if="editing.notes?.length" class="form-banner form-notes" data-test="form-import-notes">
          <p v-for="n in editing.notes" :key="n.key">{{ t(n.key, n.params ?? {}) }}</p>
        </div>

        <div
          data-test="form-body"
          :inert="conflict ? true : undefined"
          :aria-describedby="conflict ? 'exit-draft-conflict' : undefined"
          :class="{ 'form-body--held': conflict }"
        >
          <EntryForm
            :key="formKey"
            ref="form"
            v-model="formValue"
            :schema="schema"
            side="client"
            kind="client_group"
            :existing-names="existingNames"
            :used-ports="[]"
            :client-groups="formGroups"
            :pems="formPems"
            :pem-holds="formPemHolds"
            :fresh="editing.fresh"
          />
        </div>
        <!-- A long form's end: Save again, so it isn't a scroll back to the top away. -->
        <div class="form-foot">
          <button type="button" class="ui-btn ui-btn--tinted" :disabled="busy || !!conflict" data-test="form-save-end" @click="onSave">{{ t('listeners.form.save') }}</button>
        </div>
      </section>
    </div>

    <AddExitDialog :open="addOpen" :groups="[...groups.keys()]" :existing-names="namesInUse(allRows)" @create="openNew" @close="addOpen = false" />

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
      :comments="adoptInfo.comments"
      :rename="adoptInfo.rename"
      @confirm="confirm"
      @close="review.close()"
      @load-live="loadLive"
    />
    <ReviewDialog
      :open="review.open.value && pending?.kind !== 'adopt'"
      file="panel"
      :title="pending?.title ?? null"
      :base="pending?.base ?? ''"
      :next="pending?.next ?? ''"
      :summary="pending?.summary ?? null"
      :impact="impact"
      :acknowledge="pending?.kind === 'form' ? null : (reviewWarning?.ack ?? null)"
      mode="apply"
      :phase="review.phase.value"
      :outcome="review.outcome.value"
      :error="review.error.value"
      :error-kind="review.errorKind.value"
      @confirm="confirm"
      @close="review.close()"
      @load-live="loadLive"
    >
      <template #notes>
        <ExitWarning v-if="reviewWarning" :warning="reviewWarning" />
      </template>
    </ReviewDialog>
  </div>
</template>

<style scoped>
.exits-view {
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

.exits-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  align-items: start;
  min-width: 0;
}

.exits-grid--split {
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

.form-notes {
  flex-direction: column;
  align-items: stretch;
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
