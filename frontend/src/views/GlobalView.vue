<script setup lang="ts">
// The Global page (specs/27-protocol-forms.md, "Stage 4", Global; spec 28): shoes' two
// singletons, one `global_settings` (an old `global_limits` counting as one) and one
// `cache_file_path` across every config file ("may only be specified once across all config
// files", src/config/validate.rs:157, :167 at v0.3.7). The page writes `global_settings`: an
// entry written `global_limits` opens in the form, and saving, toggling or adopting it writes the
// current name. Each card shows
// the entry from whichever source holds it: the panel's opens its form (the limits) or is the
// switch (the cache); the YAML editor's offers Adopt and the page offers no second one; the
// main.yaml one is read-only. With none anywhere, the card offers to add it. The hub's name
// check refuses a second one anyway.
//
// The limits are an EntryForm (`kind: 'global_settings'`), with the entries page's drafts
// (`global:<id>`), review and row actions (useEntriesPage). The cache is a switch: each change
// is one review, and every one of them, off included, is a restart (shoes refuses to reload a
// `cache_file_path` change, control/runtime.rs:195-200; the hub's impact check says so too).
// Phone: the cards, then a full-screen form; desk (≥ 1024 px): cards and form side by side.
//
// This route is lazy, and with it the forms (ajv included).
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import DataCard from '../components/common/DataCard.vue'
import ReviewDialog from '../components/config/ReviewDialog.vue'
import EntryStaleBanner from '../components/config/EntryStaleBanner.vue'
import EntryApplyStatus from '../components/config/EntryApplyStatus.vue'
import EntryForm from '../components/forms/EntryForm.vue'
import CacheSwitch from '../components/global/CacheSwitch.vue'
import { cacheSummary, limitLines } from '../components/global/global-info'
import GlobalRow, { type GlobalItem } from '../components/global/GlobalRow.vue'
import AdoptDialog from '../components/listeners/AdoptDialog.vue'
import { entriesByName, renderOrder, rowKey } from '../components/listeners/listener-info'
import { useEntriesPage, type EntryAction, type Found } from '../composables/useEntriesPage'
import { useMediaQuery } from '../composables/useMediaQuery'
import { useSessionStore } from '../stores/session'
import type { EntryRow, ManagedEntry } from '../types/hub'

type Obj = Record<string, unknown>

const { t } = useI18n()
const session = useSessionStore()
const desk = useMediaQuery('(min-width: 1024px)')

const NOUNS: Record<string, string> = { global_settings: 'global.noun.limits', cache_file: 'global.noun.cache' }
const nounOf = (kind: string) => t(NOUNS[kind] ?? 'global.noun.limits')

const {
  entries,
  schema,
  reloadAll,
  loadLive,
  allRows,
  rows,
  managed,
  sides,
  editing,
  formValue,
  formKey,
  stale,
  refused,
  draftRestored,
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
  refusal,
  adoptInfo,
  busy,
  ask,
  confirm,
  save,
  rowAction,
  hasDraft,
} = useEntriesPage({ page: 'global', kinds: ['global_settings', 'cache_file'], noun: nounOf, label: (r) => nounOf(r.kind) })

const adoptable = computed(() => session.features.includes('forms-adopt'))
const loaded = computed(() => entries.view.value !== null)

// ── The rows ──
const ordered = computed(() => renderOrder(rows.value))
const itemOf = (r: EntryRow): GlobalItem => ({
  key: rowKey(r),
  row: r,
  draft: hasDraft(r),
  label: nounOf(r.kind),
  // Singletons have nothing to name: Adopt never renames one, and no form opens after it.
  named: true,
  summary: r.kind === 'cache_file' ? cacheSummary(r.entry, session.dirs) : t('global.limits.defaults'),
  lines: r.kind === 'cache_file' ? [] : limitLines(r.entry),
  editable: r.kind === 'global_settings',
})
const limitItems = computed(() => ordered.value.filter((r) => r.kind === 'global_settings').map(itemOf))
const cacheRows = computed(() => ordered.value.filter((r) => r.kind === 'cache_file'))
/** The panel's cache row: the switch. One from another source stands in for the switch instead. */
const cachePanel = computed(() => cacheRows.value.find((r) => r.source === 'panel') ?? null)
const cacheOthers = computed(() => cacheRows.value.filter((r) => r.source !== 'panel').map(itemOf))
const dnsGroups = computed(() => entriesByName(allRows.value, 'dns_group'))
// The NTP server may not sit in a fake IP pool or on a TUN endpoint (config/fake_dns.rs).
const tuns = computed(() => new Map(allRows.value.flatMap((r) => (r.kind === 'tun' && r.entry ? [[rowKey(r), r.entry] as [string, Obj]] : []))))

function onRowAction(action: EntryAction, item: GlobalItem) {
  void rowAction(action, item)
}

// ── The limits form ──
const formTitle = computed(() => {
  const e = editing.value
  if (!e) return ''
  return t(e.id === null ? 'global.form.new' : 'global.form.edit')
})
const addButton = shallowRef<HTMLButtonElement | null>(null)
function addLimits() {
  openEntry({ global_settings: {} }, { certificate: false, kind: 'global_settings' }, addButton.value)
}

// ── The cache switch ──
/** Every change to `cache_file_path`, off included, restarts shoes (the hub's impact.rs). */
const RESTART: Found = { impact: { kind: 'restart', dropped: [] }, certificates: [] }
const cacheRefused = shallowRef<string[]>([])
const cacheStarting = shallowRef(false)
const cacheBusy = computed(() => busy.value || cacheStarting.value || !loaded.value)

async function cacheChange(change: 'on' | 'off' | 'path', path = '') {
  // Recorded first: the switch and the path's Save disable themselves while the hub checks, which
  // drops their focus, so the review couldn't find its opener after (the 2026-11-07 retest).
  const active = document.activeElement
  const from = active instanceof HTMLElement && active !== document.body ? active : null
  cacheRefused.value = []
  const r = cachePanel.value
  const before = managed.value
  const msg = (m: string) => m || undefined
  if (change === 'off') {
    if (r?.id === undefined) return
    const id = r.id
    ask({ kind: 'row', title: t('global.review.cacheOff'), ...(await sides(before, before.filter((m) => m.id !== id))), run: (m) => entries.remove(id, msg(m)) }, RESTART, from)
    return
  }
  const entry: Obj = { cache_file_path: path }
  // The hub's check first: a clash or a refusal shows on the card, and its impact in the review.
  let found = RESTART
  cacheStarting.value = true
  try {
    const result = await entries.check(entry, r?.id)
    if (!result.ok) {
      cacheRefused.value = result.problems.map((p) => p.message)
      return
    }
    if (result.impact) found = result
  } catch {
    // No answer: the hub checks again when it applies, and a cache change is a restart.
  } finally {
    cacheStarting.value = false
  }
  const id = r?.id
  const after: ManagedEntry[] =
    id === undefined
      ? [...before, { id: before.reduce((m, x) => Math.max(m, x.id), 0) + 1, enabled: true, note: '', entry }]
      : before.map((m) => (m.id === id ? { ...m, enabled: true, entry } : m))
  ask(
    {
      kind: 'row',
      title: t(change === 'on' ? 'global.review.cacheOn' : 'global.review.cachePath'),
      ...(await sides(before, after)),
      run: (m) => (id === undefined ? entries.add(entry, { message: msg(m) }) : entries.replace(id, entry, { enabled: true, message: msg(m) })),
    },
    found,
    from,
  )
}

const showList = computed(() => desk.value || !editing.value)
</script>

<template>
  <div class="global-view" :aria-busy="schema && loaded ? 'false' : 'true'">
    <!-- Always in the page, so the announcement is heard when the text changes. -->
    <p class="sr-live" role="status" aria-live="polite">{{ editing && draftRestored ? t('listeners.form.draftRestored') : '' }}</p>
    <header class="page-header">
      <div>
        <h1 class="page-title">{{ t('global.title') }}</h1>
        <p class="page-subtitle">{{ t('global.subtitle') }}</p>
      </div>
    </header>

    <EntryApplyStatus :outcome="status" :unchanged="unchanged" @dismiss="dismissStatus" />

    <p v-if="entries.error.value" class="error-banner" role="alert">{{ t('global.loadError', { message: entries.error.value.message }) }}</p>

    <div class="global-grid" :class="{ 'global-grid--split': desk && editing }">
      <div v-show="showList" class="cards">
        <DataCard ref="listCard" class="list-card" :title="t('global.limits.title')" data-test="limits">
          <ul v-if="limitItems.length" class="global-rows" :aria-label="t('global.limits.title')">
            <GlobalRow
              v-for="item in limitItems"
              :key="item.key"
              :item="item"
              :selected="editing?.key === item.key"
              :adoptable="adoptable"
              :busy="busy || !schema"
              @action="onRowAction($event, item)"
            />
          </ul>
          <template v-else-if="loaded">
            <p class="global-empty">{{ t('global.limits.none') }}</p>
            <div v-if="newDraft && editing?.id !== null" class="draft-note" data-test="new-draft">
              <p class="draft-text">{{ t('global.draft.found') }}</p>
              <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="!schema" @click="resumeNew">{{ t('global.draft.resume') }}</button>
              <button type="button" class="ui-btn ui-btn--small ui-btn--danger" @click="discardNew">{{ t('global.draft.discard') }}</button>
            </div>
            <button
              v-else-if="editing?.id !== null"
              ref="addButton"
              type="button"
              class="ui-btn ui-btn--tinted global-add"
              :disabled="!schema || busy"
              data-test="limits-add"
              @click="addLimits"
            >
              {{ t('global.limits.add') }}
            </button>
          </template>
        </DataCard>

        <DataCard class="list-card" :title="t('global.cache.title')" data-test="cache">
          <ul v-if="cacheOthers.length" class="global-rows" :aria-label="t('global.cache.title')">
            <GlobalRow v-for="item in cacheOthers" :key="item.key" :item="item" :selected="false" :adoptable="adoptable" :busy="busy" @action="onRowAction($event, item)" />
          </ul>
          <CacheSwitch v-else :row="cachePanel" :dirs="session.dirs" :dns-groups="dnsGroups" :busy="cacheBusy" :refused="cacheRefused" @on="cacheChange('on', $event)" @off="cacheChange('off')" @path="cacheChange('path', $event)" />
        </DataCard>
      </div>

      <section v-if="editing && schema" class="form-pane" aria-labelledby="global-form-title" data-test="global-form">
        <div class="form-head">
          <h2 id="global-form-title" ref="formHeading" class="form-title" tabindex="-1">{{ formTitle }}</h2>
          <div class="form-actions">
            <button type="button" class="ui-btn" data-test="form-close" @click="closeForm">{{ t('listeners.form.close') }}</button>
            <button type="button" class="ui-btn ui-btn--danger" data-test="form-discard" @click="discard">{{ t('listeners.form.discard') }}</button>
            <button ref="formSave" type="button" class="ui-btn ui-btn--tinted" :disabled="busy || !!conflict" data-test="form-save" @click="save">{{ t('listeners.form.save') }}</button>
          </div>
        </div>

        <EntryStaleBanner v-if="stale" :live="stale.live" :row-changed="stale.rowChanged" @reload="reloadAll" />
        <div v-if="refused.length" class="form-banner form-banner--danger" role="alert" data-test="form-refused">
          <p>{{ t('listeners.form.refused') }}</p>
          <ul class="form-refused">
            <li v-for="(m, i) in refused" :key="i">{{ m }}</li>
          </ul>
        </div>
        <p v-if="draftRestored" class="form-banner" data-test="form-draft">{{ t('listeners.form.draftRestored') }}</p>
        <div v-if="conflict" id="global-draft-conflict" class="form-banner form-banner--warn" role="alert" data-test="form-draft-conflict">
          <span>{{ t('listeners.form.draftConflict', conflictNames ?? { draft: '', current: '' }) }} {{ t('listeners.form.draftChoose') }}</span>
          <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" data-test="use-draft" @click="useConflictDraft">{{ t('listeners.form.useDraft') }}</button>
          <button type="button" class="ui-btn ui-btn--small ui-btn--danger" data-test="drop-draft" @click="dropConflictDraft">{{ t('listeners.form.dropDraft') }}</button>
        </div>

        <div
          data-test="form-body"
          :inert="conflict ? true : undefined"
          :aria-describedby="conflict ? 'global-draft-conflict' : undefined"
          :class="{ 'form-body--held': conflict }"
        >
          <EntryForm
            :key="formKey"
            ref="form"
            v-model="formValue"
            :schema="schema"
            side="server"
            :kind="editing.kind"
            :existing-names="[]"
            :used-ports="[]"
            :dns-groups="dnsGroups"
            :tuns="tuns"
            :dirs="session.dirs"
            :fresh="editing.fresh"
          />
        </div>
        <div class="form-foot">
          <button type="button" class="ui-btn ui-btn--tinted" :disabled="busy || !!conflict" data-test="form-save-end" @click="save">{{ t('listeners.form.save') }}</button>
        </div>
      </section>
    </div>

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
      :renamed-key="adoptInfo.renamedKey"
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
      :refusal="refusal"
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
.global-view {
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

.global-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  align-items: start;
  min-width: 0;
}

.global-grid--split {
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
}

.cards {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.list-card {
  min-width: 0;
}

.global-rows {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.global-empty {
  margin: 0 0 12px;
  color: var(--text-secondary);
  font-size: 0.85rem;
  line-height: 1.5;
}

.global-add {
  align-self: flex-start;
}

.draft-note {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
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
