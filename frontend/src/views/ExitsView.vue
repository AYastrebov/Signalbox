<script setup lang="ts">
// The Exits page (specs/27-protocol-forms.md, "Stage 3"): every client group from all three
// sources, the group form for panel rows, Adopt and Edit as YAML. A row shows its members, the
// controller's live pick and the entries that use it; deleting or renaming a group in use warns
// with those entries first. Every change goes through the review dialog and the hub's pipeline.
// Phone: the list, then a full-screen form; desk (≥ 1024 px): list and form side by side. The
// form, drafts, review and row actions are the entries page's (useEntriesPage).
//
// This route is lazy, and with it the forms (ajv included).
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { RouteLocationRaw } from 'vue-router'
import DataCard from '../components/common/DataCard.vue'
import ReviewDialog from '../components/config/ReviewDialog.vue'
import AddExitDialog from '../components/exits/AddExitDialog.vue'
import ExitList from '../components/exits/ExitList.vue'
import type { ExitItem, UseRef } from '../components/exits/ExitRow.vue'
import { clientGroups, inSelector, memberLine, membersOf, usedBy } from '../components/exits/exit-info'
import EntryForm from '../components/forms/EntryForm.vue'
import AdoptDialog from '../components/listeners/AdoptDialog.vue'
import { controlNames, namesInUse, renderOrder, rowKey } from '../components/listeners/listener-info'
import type { EntryAction } from '../composables/useEntriesPage'
import { useEntriesPage } from '../composables/useEntriesPage'
import { useMediaQuery } from '../composables/useMediaQuery'
import { useProxies } from '../composables/useProxies'
import { useSessionStore } from '../stores/session'
import type { EntryRow } from '../types/hub'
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
  pending,
  impact,
  adoptInfo,
  busy,
  confirm,
  save,
  rowAction,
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
const listenerNames = computed(() => controlNames(allRows.value))

const TYPE_KEYS: Record<string, string> = { 'round-robin': 'exits.type.roundRobin', selector: 'exits.type.selector', 'url-test': 'exits.type.urlTest', fallback: 'exits.type.fallback' }
const typeLabel = (entry: Obj | null) => {
  const type = typeof entry?.type === 'string' ? entry.type : 'round-robin'
  return TYPE_KEYS[type] ? t(TYPE_KEYS[type]) : type
}

const USE_KEYS: Record<string, string> = { server: 'server', tun: 'tun', client_group: 'clientGroup', rule_group: 'ruleGroup', dns_group: 'dnsGroup' }

/** How the list names an entry that uses a group. */
function useName(r: EntryRow): string {
  const e = r.entry ?? {}
  if (r.kind === 'server' || r.kind === 'tun') return listenerNames.value.get(rowKey(r)) ?? `#${r.index + 1}`
  for (const k of ['client_group', 'rule_group', 'dns_group', 'name']) if (typeof e[k] === 'string' && e[k]) return e[k] as string
  return r.name ?? `#${r.index + 1}`
}

/** Where to change it: a listener on the Listeners page, a custom entry in the editor; main.yaml is read-only. */
function useLink(r: EntryRow): RouteLocationRaw | null {
  if (r.source === 'main') return null
  if (r.source === 'custom') return { name: 'config' }
  return r.kind === 'server' || r.kind === 'tun' ? { name: 'listeners' } : null
}

const usesOf = (name: string): UseRef[] =>
  usedBy(allRows.value, name).map((r) => ({
    key: rowKey(r),
    text: t(`exits.usedBy.${USE_KEYS[r.kind] ?? 'other'}`, { name: useName(r) }),
    source: r.source,
    to: useLink(r),
  }))

/** The controller's choice for a group: a selector's, a URL test's (with its delay), a fallback's. */
function pickOf(name: string): ExitItem['pick'] {
  const p = proxies.value?.[name] as (Obj & { type?: string; now?: unknown; history?: { delay: number }[] }) | undefined
  if (!p || typeof p.now !== 'string' || !p.now) return null
  const now = p.now
  let text: string
  if (p.type === 'Selector') text = t('exits.pick.selector', { name: now })
  else if (p.type === 'Fallback') text = t('exits.pick.fallback', { name: now })
  else if (p.type === 'URLTest') {
    const delay = proxies.value?.[now]?.history.at(-1)?.delay ?? p.history?.at(-1)?.delay
    text = t('exits.pick.urlTest', { name: delay ? t('exits.pick.delay', { name: now, delay: formatMs(delay) }) : now })
  } else return null
  return { text, link: `/proxies#proxy-${encodeURIComponent(name)}`, linkLabel: t('exits.pick.link', { name }) }
}

const items = computed<ExitItem[]>(() =>
  renderOrder(rows.value).map((r) => {
    const label = labelFor(r)
    const at = panelRows.value.indexOf(r)
    const named = typeof r.entry?.client_group === 'string' && r.entry.client_group !== ''
    return {
      key: rowKey(r),
      row: r,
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
interface Warning {
  text: string
  uses: UseRef[]
  selector: boolean
}
const warning = shallowRef<Warning | null>(null)

function onRowAction(action: EntryAction, item: ExitItem) {
  warning.value = null
  const off = action === 'toggle' && item.row.enabled !== false
  if ((action === 'delete' || off) && item.usedBy.length) {
    warning.value = { text: t(action === 'delete' ? 'exits.warn.delete' : 'exits.warn.disable', { name: item.label }), uses: item.usedBy, selector: false }
  }
  rowAction(action, item)
}

function onSave() {
  warning.value = null
  const original = editing.value?.original
  const before = original?.client_group
  const after = editedName.value
  if (original && typeof before === 'string' && before && after && after !== before) {
    const uses = usesOf(before)
    const selector = inSelector(groups.value, before, original)
    if (uses.length || selector) warning.value = { text: uses.length ? t('exits.warn.rename', { before, after }) : '', uses, selector }
  }
  void save()
}

// ── The form ──
const existingNames = computed(() => namesInUse(allRows.value, editing.value?.key))
/** Every other group, from every source: the form's reference picker and its checks. */
const formGroups = computed(() => clientGroups(allRows.value.filter((r) => rowKey(r) !== editing.value?.key)))
const formTitle = computed(() =>
  editing.value?.id === null ? t('exits.form.new') : t('exits.form.edit', { name: editedName.value ?? labelOf(editing.value?.key ?? '') }),
)

// ── Add ──
const addOpen = shallowRef(false)
const addButton = shallowRef<HTMLButtonElement | null>(null)

function openNew(entry: Obj) {
  addOpen.value = false
  openEntry(entry, { certificate: false, kind: 'client_group' }, addButton.value)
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
            <button type="button" class="ui-btn ui-btn--tinted" :disabled="busy || !!conflict" data-test="form-save" @click="onSave">{{ t('listeners.form.save') }}</button>
          </div>
        </div>

        <p v-if="stale" class="form-banner form-banner--warn" role="alert" data-test="form-stale">
          <span>{{ t('listeners.form.stale', { id: stale.live ?? '?' }) }}</span>
          <button type="button" class="ui-btn ui-btn--small" data-test="form-reload" @click="reloadAll">{{ t('listeners.form.reload') }}</button>
        </p>
        <div v-if="refused.length" class="form-banner form-banner--danger" role="alert" data-test="form-refused">
          <p>{{ t('listeners.form.refused') }}</p>
          <ul class="form-refused">
            <li v-for="(m, i) in refused" :key="i">{{ m }}</li>
          </ul>
        </div>
        <p v-if="draftRestored" class="form-banner" data-test="form-draft">{{ t('listeners.form.draftRestored') }}</p>
        <div v-if="conflict" id="exit-draft-conflict" class="form-banner form-banner--warn" role="alert" data-test="form-draft-conflict">
          <span>{{ t('listeners.form.draftConflict', conflictNames ?? { draft: '', current: '' }) }} {{ t('listeners.form.draftChoose') }}</span>
          <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" data-test="use-draft" @click="useConflictDraft">{{ t('listeners.form.useDraft') }}</button>
          <button type="button" class="ui-btn ui-btn--small ui-btn--danger" data-test="drop-draft" @click="dropConflictDraft">{{ t('listeners.form.dropDraft') }}</button>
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
    >
      <template #notes>
        <div v-if="warning" class="exit-warning" role="alert" data-test="exit-warning">
          <template v-if="warning.uses.length">
            <p class="exit-warning-text">{{ warning.text }}</p>
            <ul class="exit-warning-list">
              <li v-for="u in warning.uses" :key="u.key">
                <i18n-t keypath="exits.warn.source" scope="global">
                  <template #entry>
                    <RouterLink v-if="u.to" :to="u.to" class="exit-warning-link touch-target">{{ u.text }}</RouterLink>
                    <span v-else>{{ u.text }}</span>
                  </template>
                  <template #source>{{ t(`listeners.source.${u.source}`) }}</template>
                </i18n-t>
              </li>
            </ul>
          </template>
          <p v-if="warning.selector" class="exit-warning-text" data-test="exit-warning-selector">{{ t('exits.renameSelector') }}</p>
        </div>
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

.exit-warning {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 14px;
  border: 1px solid var(--warning);
  border-radius: var(--radius-sm);
  font-size: 0.84rem;
  line-height: 1.5;
  color: var(--text-primary);
}

.exit-warning-text {
  margin: 0;
}

.exit-warning-list {
  margin: 0;
  padding-left: 1.1rem;
  font-family: var(--font-mono);
  font-size: 0.8rem;
  overflow-wrap: anywhere;
}

.exit-warning-link {
  color: var(--accent);
}

@media (max-width: 480px) {
  .form-pane {
    padding: 12px;
  }
}
</style>
