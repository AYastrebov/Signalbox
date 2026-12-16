<script setup lang="ts">
// The Certificates page (specs/27-protocol-forms.md, "Stage 4", Certificates): every certificate
// source and PEM from all three sources, in two sections, their forms for panel rows, Adopt and
// Edit as YAML. A row shows its kind (Files, ACME, PEM), its domains or paths (never a PEM's
// text) and the entries that use it (certificate-info `usedBy`, by shape). Deleting, disabling
// or renaming one in use warns with those entries: shoes refuses an unknown certificate_source
// and reads a missing PEM name as a path (certificates/mod.rs:713-752 at v0.3.7). Until when each
// is valid comes from the hub (spec 36, lib/certificates.ts), with a third section for those a
// listener names by path or holds as text. A PEM file offers
// Reload shoes (`POST config/reload`), as a rule-set file does on the Routing page.
// Phone: the lists, then a full-screen form; desk (≥ 1024 px): lists and form side by side. The
// form, drafts, review and row actions are the entries page's (useEntriesPage).
//
// This route is lazy, and with it the forms (ajv included).
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { RouteLocationRaw } from 'vue-router'
import AddCertificateDialog from '../components/certificates/AddCertificateDialog.vue'
import { certificateSources, isPemFile, pemHolds, pemNames, summary, usedBy } from '../components/certificates/certificate-info'
import CertificateList from '../components/certificates/CertificateList.vue'
import type { CertificateAction, CertificateItem } from '../components/certificates/CertificateRow.vue'
import DirectCertificates, { type DirectCertificate } from '../components/certificates/DirectCertificates.vue'
import DataCard from '../components/common/DataCard.vue'
import ReviewDialog from '../components/config/ReviewDialog.vue'
import EntryStaleBanner from '../components/config/EntryStaleBanner.vue'
import EntryApplyStatus from '../components/config/EntryApplyStatus.vue'
import ExitWarning, { type ExitWarningInfo } from '../components/exits/ExitWarning.vue'
import type { UseRef } from '../components/exits/ExitRow.vue'
import EntryForm from '../components/forms/EntryForm.vue'
import AdoptDialog from '../components/listeners/AdoptDialog.vue'
import { kindNamesInUse, renderOrder, rowKey, useLabel } from '../components/listeners/listener-info'
import { useEntriesPage } from '../composables/useEntriesPage'
import { useMediaQuery } from '../composables/useMediaQuery'
import type { EntryKind } from '../forms/entry-kinds'
import { useSessionStore } from '../stores/session'
import { certificates, certificatesFailed, loadCertificates } from '../lib/certificates'
import { certificateTrouble } from '../lib/hub-health'
import type { EntryRow } from '../types/hub'

type Obj = Record<string, unknown>
type CertKind = 'certificate_source' | 'pem'

const { t } = useI18n()
const session = useSessionStore()
const desk = useMediaQuery('(min-width: 1024px)')

const NOUNS: Record<CertKind, string> = { certificate_source: 'certificates.noun.source', pem: 'certificates.noun.pem' }
const certKind = (k: string): CertKind => (k === 'pem' ? 'pem' : 'certificate_source')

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
  certificates: outOfDate,
  adoptInfo,
  busy,
  confirm,
  save,
  rowAction,
  hasDraft,
  askReload,
} = useEntriesPage({ page: 'certificates', kinds: ['certificate_source', 'pem'], noun: (kind) => t(NOUNS[certKind(kind)]), label: labelFor })

/** An entry's own name, or null. */
function nameOf(r: EntryRow): string | null {
  const name = r.entry?.[certKind(r.kind)]
  return typeof name === 'string' && name ? name : null
}

/** An entry's label everywhere: its name, else `#<id>` or its position. */
function labelFor(r: EntryRow): string {
  return nameOf(r) ?? (r.source === 'panel' ? `#${r.id}` : r.name ?? `#${r.index + 1}`)
}

// ── The lists ──
const adoptable = computed(() => session.features.includes('forms-adopt'))

const dated = computed(() => session.features.includes('certificate-status'))
// With the rows, so after every apply, and when the hub's own look found a change. An unchanged
// look gives the same key.
const troubleKey = computed(() => JSON.stringify(certificateTrouble.value))
watch([() => entries.view.value, troubleKey, dated], ([view]) => view && dated.value && void loadCertificates(), { immediate: true })
const entryKey = (e: { source: string; id: number | null; index: number }) => (e.source === 'panel' ? `panel:${e.id}` : `${e.source}:${e.index}`)
const byEntry = computed(() => new Map(dated.value ? certificates.value.flatMap((c) => (c.entry ? [[entryKey(c.entry), c] as const] : [])) : []))

const USE_KEYS: Record<string, string> = { server: 'server', tun: 'tun', client_group: 'clientGroup', rule_group: 'ruleGroup', dns_group: 'dnsGroup' }

/** Where to change it: a listener on the Listeners page, an exit on Exits, a group on Routing, a custom entry in the editor. */
function useLink(r: EntryRow): RouteLocationRaw | null {
  if (r.source === 'main') return null
  if (r.source === 'custom') return { name: 'config' }
  if (r.kind === 'server' || r.kind === 'tun') return { name: 'listeners' }
  if (r.kind === 'client_group') return { name: 'exits' }
  return r.kind === 'rule_group' || r.kind === 'dns_group' ? { name: 'routing' } : null
}

const useOf = (r: EntryRow): UseRef => ({
  key: rowKey(r),
  text: t(`exits.usedBy.${USE_KEYS[r.kind] ?? 'other'}`, { name: useLabel(r) }),
  source: r.source,
  to: useLink(r),
})
const usesOf = (kind: CertKind, name: string): UseRef[] => usedBy(allRows.value, kind, name).map(useOf)

/** The certificates with no entry of their own: a listener names the file, or holds the text. */
const directItems = computed<DirectCertificate[]>(() => {
  if (!dated.value) return []
  const rowOf = new Map(allRows.value.map((r) => [rowKey(r), r]))
  return certificates.value
    .filter((c) => !c.entry)
    .map((certificate, i) => {
      const users = certificate.listeners.flatMap((l) => rowOf.get(entryKey(l)) ?? [])
      return { key: certificate.path ?? `text-${i}`, certificate, usedBy: users.map(useOf) }
    })
})

function kindLabel(r: EntryRow): string {
  if (r.kind === 'pem') return t('certificates.kind.pem')
  return t(r.entry?.type === 'acme' ? 'certificates.kind.acme' : 'certificates.kind.files')
}

const itemOf = (r: EntryRow): CertificateItem => {
  const name = nameOf(r)
  const kind = certKind(r.kind)
  const acme = kind === 'certificate_source' && r.entry?.type === 'acme' && name !== null
  return {
    key: rowKey(r),
    row: r,
    draft: hasDraft(r),
    label: labelFor(r),
    named: name !== null,
    kindLabel: kindLabel(r),
    summary: summary(r, session.dirs),
    certificate: byEntry.value.get(rowKey(r)),
    usedBy: name ? usesOf(kind, name) : [],
    reload: isPemFile(r),
    // shoes logs "Certificate source <name> …" (certificates/acme.rs:533, :730, :1049); Logs matches case-insensitively.
    logs: acme ? `/logs?q=${encodeURIComponent(`certificate source ${name}`)}` : null,
  }
}

const ordered = computed(() => renderOrder(rows.value))
const sourceItems = computed(() => ordered.value.filter((r) => r.kind === 'certificate_source').map(itemOf))
const pemItems = computed(() => ordered.value.filter((r) => r.kind === 'pem').map(itemOf))

// ── Warnings: an entry in use, before it's deleted, disabled or renamed ──
const rowWarning = shallowRef<ExitWarningInfo | null>(null)
const renameWarning = shallowRef<ExitWarningInfo | null>(null)
/** The PEM a reload's note names. */
const reloadName = shallowRef('')
const reviewWarning = computed(() => (pending.value?.kind === 'form' ? renameWarning.value : rowWarning.value))
watch(formKey, () => (renameWarning.value = null))

function onRowAction(action: CertificateAction, item: CertificateItem) {
  rowWarning.value = null
  if (action === 'reload') {
    reloadName.value = item.label
    askReload(t('certificates.review.reload'))
    return
  }
  const off = action === 'toggle' && item.row.enabled !== false
  if ((action === 'delete' || off) && item.usedBy.length) {
    rowWarning.value = {
      text: t(action === 'delete' ? 'certificates.warn.delete' : 'certificates.warn.disable', { name: item.label }),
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
    const uses = usesOf(certKind(e.kind), before)
    if (uses.length) renameWarning.value = { text: t('certificates.warn.rename', { before, after }), uses, selector: false }
  }
  void save()
}

// ── The form ──
/** Every row but the one being edited: the form looks across the rest, its previous version excluded. */
const otherRows = computed(() => allRows.value.filter((r) => rowKey(r) !== editing.value?.key))
const formSources = computed(() => certificateSources(otherRows.value))
const formPems = computed(() => pemNames(otherRows.value))
const formPemHolds = computed(() => pemHolds(otherRows.value))
/** The other entries' names of the edited kind: certificate sources and PEMs are separate namespaces. */
const existingNames = computed(() => (editing.value ? kindNamesInUse(otherRows.value, editing.value.kind === 'pem' ? 'pem' : 'certificate_source') : []))
/** Every server entry from every source: HTTP-01 addresses and TLS targets are checked against them. */
const formServers = computed(() => allRows.value.flatMap((r) => (r.kind === 'server' && r.entry && !(r.source === 'panel' && r.enabled === false) ? [r.entry] : [])))
const formTitle = computed(() => {
  const e = editing.value
  if (!e) return ''
  if (e.id === null) return t(e.kind === 'pem' ? 'certificates.form.newPem' : 'certificates.form.newSource')
  return t('certificates.form.edit', { name: editedName.value ?? labelOf(e.key) })
})

// ── Add ──
const addOpen = shallowRef(false)
const addButton = shallowRef<HTMLButtonElement | null>(null)
const allSourceNames = computed(() => [...certificateSources(allRows.value).keys()])
const allPemNames = computed(() => pemNames(allRows.value))

function openNew(entry: Obj, kind: EntryKind) {
  addOpen.value = false
  openEntry(entry, { certificate: false, kind }, addButton.value)
}

const showList = computed(() => desk.value || !editing.value)
</script>

<template>
  <div class="certificates-view">
    <!-- Always in the page, so the announcement is heard when the text changes. -->
    <p class="sr-live" role="status" aria-live="polite">{{ editing && draftRestored ? t('listeners.form.draftRestored') : '' }}</p>
    <header class="page-header">
      <div>
        <h1 class="page-title">{{ t('certificates.title') }}</h1>
        <p class="page-subtitle">{{ t('certificates.subtitle') }}</p>
      </div>
    </header>

    <EntryApplyStatus :outcome="status" :unchanged="unchanged" @dismiss="dismissStatus" />

    <p v-if="entries.error.value" class="error-banner" role="alert">{{ t('certificates.loadError', { message: entries.error.value.message }) }}</p>

    <p v-if="dated && certificatesFailed" class="error-banner" role="alert" data-test="validity-error">{{ t('certificates.validity.loadError') }}</p>

    <div class="certificates-grid" :class="{ 'certificates-grid--split': desk && editing }">
      <div v-show="showList" class="lists">
        <DataCard ref="listCard" class="list-card" :title="t('certificates.sources')" data-test="certificate-sources">
          <template #header-actions>
            <button ref="addButton" type="button" class="ui-btn ui-btn--tinted ui-btn--small" :disabled="!schema" data-test="add-certificate" @click="addOpen = true">
              {{ t('certificates.add') }}
            </button>
          </template>
          <div v-if="newDraft && editing?.id !== null" class="draft-note" data-test="new-draft">
            <p class="draft-text">{{ t('certificates.draft.found') }}</p>
            <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="!schema" @click="resumeNew">{{ t('certificates.draft.resume') }}</button>
            <button type="button" class="ui-btn ui-btn--small ui-btn--danger" @click="discardNew">{{ t('certificates.draft.discard') }}</button>
          </div>
          <CertificateList
            :items="sourceItems"
            :label="t('certificates.sources')"
            :empty="t('certificates.emptySources')"
            :selected="editing?.key ?? null"
            :adoptable="adoptable"
            :busy="busy || !schema"
            @action="onRowAction"
          />
        </DataCard>
        <DataCard class="list-card" :title="t('certificates.pems')" data-test="pems">
          <CertificateList
            :items="pemItems"
            :label="t('certificates.pems')"
            :empty="t('certificates.emptyPems')"
            :selected="editing?.key ?? null"
            :adoptable="adoptable"
            :busy="busy || !schema"
            @action="onRowAction"
          />
        </DataCard>
        <DataCard v-if="directItems.length" class="list-card" :title="t('certificates.direct.title')" data-test="direct-certificates">
          <p class="direct-note">{{ t('certificates.direct.note') }}</p>
          <DirectCertificates :items="directItems" :label="t('certificates.direct.title')" />
        </DataCard>
      </div>

      <section v-if="editing && schema" class="form-pane" aria-labelledby="certificates-form-title" data-test="certificates-form">
        <div class="form-head">
          <h2 id="certificates-form-title" ref="formHeading" class="form-title" tabindex="-1">{{ formTitle }}</h2>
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
        <div v-if="conflict" id="certificates-draft-conflict" class="form-banner form-banner--warn" role="alert" data-test="form-draft-conflict">
          <span>{{ t('listeners.form.draftConflict', conflictNames ?? { draft: '', current: '' }) }} {{ t('listeners.form.draftChoose') }}</span>
          <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" data-test="use-draft" @click="useConflictDraft">{{ t('listeners.form.useDraft') }}</button>
          <button type="button" class="ui-btn ui-btn--small ui-btn--danger" data-test="drop-draft" @click="dropConflictDraft">{{ t('listeners.form.dropDraft') }}</button>
        </div>

        <div
          data-test="form-body"
          :inert="conflict ? true : undefined"
          :aria-describedby="conflict ? 'certificates-draft-conflict' : undefined"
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
            :certificate-sources="formSources"
            :pems="formPems"
            :pem-holds="formPemHolds"
            :servers="formServers"
            :dirs="session.dirs"
            :fresh="editing.fresh"
          />
        </div>
        <!-- A long form's end: Save again, so it isn't a scroll back to the top away. -->
        <div class="form-foot">
          <button type="button" class="ui-btn ui-btn--tinted" :disabled="busy || !!conflict" data-test="form-save-end" @click="onSave">{{ t('listeners.form.save') }}</button>
        </div>
      </section>
    </div>

    <AddCertificateDialog :open="addOpen" :sources="allSourceNames" :pems="allPemNames" :dirs="session.dirs" @create="openNew" @close="addOpen = false" />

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
      :certificates="outOfDate"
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
        <p v-if="pending?.reload" class="reload-note" data-test="reload-note">{{ t('certificates.reload.note', { name: reloadName }) }}</p>
        <ExitWarning v-else-if="reviewWarning" :warning="reviewWarning" />
      </template>
    </ReviewDialog>
  </div>
</template>

<style scoped>
.certificates-view {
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

.certificates-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  align-items: start;
  min-width: 0;
}

.certificates-grid--split {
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

.direct-note {
  margin: 0 0 4px;
  color: var(--text-secondary);
  font-size: 0.82rem;
  line-height: 1.5;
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
