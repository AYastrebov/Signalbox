<script setup lang="ts">
// The Routing page (specs/27-protocol-forms.md, "Stage 4", Routing; specs/28-shoes-0.3.7.md,
// "Panel"): every rule group, rule-set group and DNS group from all three sources, in two
// sections (rule groups and rule-set groups share the first, one namespace in shoes, each row
// with its kind), the group forms for panel rows, Adopt and Edit as YAML. A row shows its kind,
// a one-line summary and the entries that use it (found by shape, routing-info `usedBy`).
// Deleting, disabling or renaming a group in use warns with those entries: shoes refuses the
// change while they name it. A rule-set group offers Reload shoes (`POST config/reload`): the hub runs shoes with --no-reload, so a replaced file waits
// for one. Every change goes through the review dialog and the hub's pipeline.
// Phone: the lists, then a full-screen form; desk (≥ 1024 px): lists and form side by side. The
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
import ExitWarning, { type ExitWarningInfo } from '../components/exits/ExitWarning.vue'
import type { UseRef } from '../components/exits/ExitRow.vue'
import { clientGroups } from '../components/exits/exit-info'
import EntryForm from '../components/forms/EntryForm.vue'
import AdoptDialog from '../components/listeners/AdoptDialog.vue'
import { globalRuleCacheDir, kindNamesInUse, renderOrder, rowKey, useLabel } from '../components/listeners/listener-info'
import AddRoutingDialog from '../components/routing/AddRoutingDialog.vue'
import { dnsGroups, isSourceRow, ruleGroups, summary, usedBy, type GroupKind } from '../components/routing/routing-info'
import RoutingList from '../components/routing/RoutingList.vue'
import type { RoutingAction, RoutingItem } from '../components/routing/RoutingRow.vue'
import { useEntriesPage } from '../composables/useEntriesPage'
import { useMediaQuery } from '../composables/useMediaQuery'
import type { EntryKind } from '../forms/entry-kinds'
import { useSessionStore } from '../stores/session'
import type { EntryRow } from '../types/hub'

type Obj = Record<string, unknown>

const { t } = useI18n()
const session = useSessionStore()
const desk = useMediaQuery('(min-width: 1024px)')

const NOUNS: Record<GroupKind, string> = { rule_group: 'routing.noun.ruleGroup', rule_source_group: 'routing.noun.sourceGroup', dns_group: 'routing.noun.dnsGroup' }
const groupKind = (k: string): GroupKind => (k === 'dns_group' || k === 'rule_source_group' ? k : 'rule_group')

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
  askReload,
} = useEntriesPage({ page: 'routing', kinds: ['rule_group', 'rule_source_group', 'dns_group'], noun: (kind) => t(NOUNS[groupKind(kind)]), label: labelFor })

/** A group's own name, or null. */
function nameOf(r: EntryRow): string | null {
  const name = r.entry?.[groupKind(r.kind)]
  return typeof name === 'string' && name ? name : null
}

/** A group's label everywhere: its name, else `#<id>` or its position. */
function labelFor(r: EntryRow): string {
  return nameOf(r) ?? (r.source === 'panel' ? `#${r.id}` : r.name ?? `#${r.index + 1}`)
}

// ── The lists ──
const adoptable = computed(() => session.features.includes('forms-adopt'))

const USE_KEYS: Record<string, string> = { server: 'server', tun: 'tun', client_group: 'clientGroup', rule_group: 'ruleGroup', rule_source_group: 'sourceGroup', dns_group: 'dnsGroup' }

/** Where to change it: a listener on the Listeners page, a group here, a custom entry in the editor; main.yaml is read-only. */
function useLink(r: EntryRow): RouteLocationRaw | null {
  if (r.source === 'main') return null
  if (r.source === 'custom') return { name: 'config' }
  if (r.kind === 'server' || r.kind === 'tun') return { name: 'listeners' }
  return r.kind === 'rule_group' || r.kind === 'rule_source_group' || r.kind === 'dns_group' ? { name: 'routing' } : null
}

const usesOf = (kind: GroupKind, name: string): UseRef[] =>
  usedBy(allRows.value, kind, name).map((r) => ({
    key: rowKey(r),
    text: t(`exits.usedBy.${USE_KEYS[r.kind] ?? 'other'}`, { name: useLabel(r) }),
    source: r.source,
    to: useLink(r),
  }))

function kindLabel(r: EntryRow): string {
  if (r.kind === 'dns_group') return t('routing.kind.dns')
  return t(r.kind === 'rule_source_group' ? 'routing.kind.files' : 'routing.kind.rules')
}

const itemOf = (r: EntryRow): RoutingItem => {
  const name = nameOf(r)
  return {
    key: rowKey(r),
    row: r,
    draft: hasDraft(r),
    label: labelFor(r),
    named: name !== null,
    kindLabel: kindLabel(r),
    summary: summary(r.entry, groupKind(r.kind)),
    usedBy: name ? usesOf(groupKind(r.kind), name) : [],
    reload: isSourceRow(r),
  }
}

const ordered = computed(() => renderOrder(rows.value))
const ruleItems = computed(() => ordered.value.filter((r) => r.kind === 'rule_group' || r.kind === 'rule_source_group').map(itemOf))
const dnsItems = computed(() => ordered.value.filter((r) => r.kind === 'dns_group').map(itemOf))

// ── Warnings: a group in use, before it's deleted, disabled or renamed ──
// A row action's shows in the review dialog. A rename's shows in the form pane, since the hub's
// check refuses a rename while other entries name the group and the dialog never opens then.
const rowWarning = shallowRef<ExitWarningInfo | null>(null)
const renameWarning = shallowRef<ExitWarningInfo | null>(null)
/** The group a reload's note names. */
const reloadName = shallowRef('')
const reviewWarning = computed(() => (pending.value?.kind === 'form' ? renameWarning.value : rowWarning.value))
watch(formKey, () => (renameWarning.value = null))

function onRowAction(action: RoutingAction, item: RoutingItem) {
  rowWarning.value = null
  if (action === 'reload') {
    reloadName.value = item.label
    askReload(t('routing.review.reload'))
    return
  }
  const off = action === 'toggle' && item.row.enabled !== false
  if ((action === 'delete' || off) && item.usedBy.length) {
    rowWarning.value = {
      text: t(action === 'delete' ? 'routing.warn.delete' : 'routing.warn.disable', { name: item.label }),
      uses: item.usedBy,
      selector: false,
      ack: t('config.review.inUseAck', { name: item.label, n: item.usedBy.length }, item.usedBy.length),
    }
  }
  void rowAction(action, item)
}

function onSave() {
  renameWarning.value = null
  const e = editing.value
  const before = e?.original?.[e.kind]
  const after = editedName.value
  if (e && typeof before === 'string' && before && after && after !== before) {
    const uses = usesOf(groupKind(e.kind), before)
    if (uses.length) renameWarning.value = { text: t('routing.warn.rename', { before, after }), uses, selector: false }
  }
  void save()
}

// ── The form ──
/** Every row but the one being edited: the form looks across the rest, its previous version excluded. */
const otherRows = computed(() => allRows.value.filter((r) => rowKey(r) !== editing.value?.key))
/** The other groups' names in the edited kind's namespace: rule groups and rule-set groups share one, DNS groups have their own. */
const existingNames = computed(() => (editing.value ? kindNamesInUse(otherRows.value, groupKind(editing.value.kind)) : []))
const formRuleGroups = computed(() => ruleGroups(otherRows.value))
const formDnsGroups = computed(() => dnsGroups(otherRows.value))
const formExits = computed(() => clientGroups(allRows.value))
/** Every TUN entry from every source, by row: fake IP ranges are checked against their addresses. */
const ruleCacheDir = computed(() => globalRuleCacheDir(allRows.value))
const formTuns = computed(() => new Map(allRows.value.flatMap((r) => (r.kind === 'tun' && r.entry ? [[rowKey(r), r.entry] as [string, Obj]] : []))))
const formTitle = computed(() => {
  const e = editing.value
  if (!e) return ''
  if (e.id === null) return t(e.kind === 'dns_group' ? 'routing.form.newDns' : e.kind === 'rule_source_group' ? 'routing.form.newFiles' : 'routing.form.newRules')
  return t('routing.form.edit', { name: editedName.value ?? labelOf(e.key) })
})

// ── Add ──
const addOpen = shallowRef(false)
const addButton = shallowRef<HTMLButtonElement | null>(null)
const addDnsButton = shallowRef<HTMLButtonElement | null>(null)
/** The kind the Add dialog opens on: each section's Add starts its own. */
const addStart = shallowRef<'rules' | 'dns'>('rules')
const allRuleNames = computed(() => [...ruleGroups(allRows.value).keys()])
const allDnsNames = computed(() => [...dnsGroups(allRows.value).keys()])

function openAdd(start: 'rules' | 'dns') {
  addStart.value = start
  addOpen.value = true
}

function openNew(entry: Obj, kind: EntryKind) {
  addOpen.value = false
  openEntry(entry, { certificate: false, kind }, addStart.value === 'dns' ? addDnsButton.value : addButton.value)
}

const showList = computed(() => desk.value || !editing.value)
</script>

<template>
  <div class="routing-view">
    <!-- Always in the page, so the announcement is heard when the text changes. -->
    <p class="sr-live" role="status" aria-live="polite">{{ editing && draftRestored ? t('listeners.form.draftRestored') : '' }}</p>
    <header class="page-header">
      <div>
        <h1 class="page-title">{{ t('routing.title') }}</h1>
        <p class="page-subtitle">{{ t('routing.subtitle') }}</p>
      </div>
    </header>

    <EntryApplyStatus :outcome="status" :unchanged="unchanged" @dismiss="dismissStatus" />

    <p v-if="entries.error.value" class="error-banner" role="alert">{{ t('routing.loadError', { message: entries.error.value.message }) }}</p>

    <div class="routing-grid" :class="{ 'routing-grid--split': desk && editing }">
      <div v-show="showList" class="lists">
        <DataCard ref="listCard" class="list-card" :title="t('routing.ruleGroups')" data-test="rule-groups">
          <template #header-actions>
            <button ref="addButton" type="button" class="ui-btn ui-btn--tinted ui-btn--small" :disabled="!schema" data-test="add-routing" @click="openAdd('rules')">
              {{ t('routing.add') }}
            </button>
          </template>
          <div v-if="newDraft && editing?.id !== null" class="draft-note" data-test="new-draft">
            <p class="draft-text">{{ t('routing.draft.found') }}</p>
            <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="!schema" @click="resumeNew">{{ t('routing.draft.resume') }}</button>
            <button type="button" class="ui-btn ui-btn--small ui-btn--danger" @click="discardNew">{{ t('routing.draft.discard') }}</button>
          </div>
          <RoutingList
            :items="ruleItems"
            :label="t('routing.ruleGroups')"
            :empty="t('routing.emptyRules')"
            :selected="editing?.key ?? null"
            :adoptable="adoptable"
            :busy="busy || !schema"
            @action="onRowAction"
          />
        </DataCard>
        <DataCard class="list-card" :title="t('routing.dnsGroups')" data-test="dns-groups">
          <template #header-actions>
            <button ref="addDnsButton" type="button" class="ui-btn ui-btn--tinted ui-btn--small" :disabled="!schema" data-test="add-dns" @click="openAdd('dns')">
              {{ t('routing.addDns') }}
            </button>
          </template>
          <RoutingList
            :items="dnsItems"
            :label="t('routing.dnsGroups')"
            :empty="t('routing.emptyDns')"
            :selected="editing?.key ?? null"
            :adoptable="adoptable"
            :busy="busy || !schema"
            @action="onRowAction"
          />
        </DataCard>
      </div>

      <section v-if="editing && schema" class="form-pane" aria-labelledby="routing-form-title" data-test="routing-form">
        <div class="form-head">
          <h2 id="routing-form-title" ref="formHeading" class="form-title" tabindex="-1">{{ formTitle }}</h2>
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
        <div v-if="conflict" id="routing-draft-conflict" class="form-banner form-banner--warn" role="alert" data-test="form-draft-conflict">
          <span>{{ t('listeners.form.draftConflict', conflictNames ?? { draft: '', current: '' }) }} {{ t('listeners.form.draftChoose') }}</span>
          <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" data-test="use-draft" @click="useConflictDraft">{{ t('listeners.form.useDraft') }}</button>
          <button type="button" class="ui-btn ui-btn--small ui-btn--danger" data-test="drop-draft" @click="dropConflictDraft">{{ t('listeners.form.dropDraft') }}</button>
        </div>

        <div
          data-test="form-body"
          :inert="conflict ? true : undefined"
          :aria-describedby="conflict ? 'routing-draft-conflict' : undefined"
          :class="{ 'form-body--held': conflict }"
        >
          <EntryForm
            :key="formKey"
            ref="form"
            v-model="formValue"
            :schema="schema"
            side="server"
            :kind="editing.kind"
            :existing-names="existingNames"
            :used-ports="[]"
            :rule-groups="formRuleGroups"
            :dns-groups="formDnsGroups"
            :client-groups="formExits"
            :tuns="formTuns"
            :dirs="session.dirs"
            :rule-cache-dir="ruleCacheDir"
            :fresh="editing.fresh"
          />
        </div>
        <!-- A long form's end: Save again, so it isn't a scroll back to the top away. -->
        <div class="form-foot">
          <button type="button" class="ui-btn ui-btn--tinted" :disabled="busy || !!conflict" data-test="form-save-end" @click="onSave">{{ t('listeners.form.save') }}</button>
        </div>
      </section>
    </div>

    <AddRoutingDialog :open="addOpen" :rule-groups="allRuleNames" :dns-groups="allDnsNames" :start="addStart" @create="openNew" @close="addOpen = false" />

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
      :mode="pending?.reload ? 'reload' : 'apply'"
      :phase="review.phase.value"
      :outcome="review.outcome.value"
      :error="review.error.value"
      :error-kind="review.errorKind.value"
      @confirm="confirm"
      @close="review.close()"
      @load-live="loadLive"
    >
      <template #notes>
        <p v-if="pending?.reload" class="reload-note" data-test="reload-note">{{ t('routing.reload.note', { name: reloadName }) }}</p>
        <ExitWarning v-else-if="reviewWarning" :warning="reviewWarning" />
      </template>
    </ReviewDialog>
  </div>
</template>

<style scoped>
.routing-view {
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

.routing-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  align-items: start;
  min-width: 0;
}

.routing-grid--split {
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
}

.lists {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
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

.reload-note {
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.85rem;
  line-height: 1.5;
}

@media (max-width: 480px) {
  .form-pane {
    padding: 12px;
  }
}
</style>
