<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import DataCard from '../components/common/DataCard.vue'
import ConfigStatusStrip, { type CheckState } from '../components/config/ConfigStatusStrip.vue'
import DriftBanner from '../components/config/DriftBanner.vue'
import HistoryPanel from '../components/config/HistoryPanel.vue'
import ReviewDialog from '../components/config/ReviewDialog.vue'
import ProblemsPanel from '../components/config/ProblemsPanel.vue'
import RunningConfig from '../components/config/RunningConfig.vue'
import { hubConfigKey } from '../composables/config-context'
import { useHubConfig, type ApplyResponse } from '../composables/useHubConfig'
import { useMediaQuery } from '../composables/useMediaQuery'
import { CheckInterruptedError, useReviewDialog } from '../composables/useReviewDialog'
import { clearDraft, loadDraft, saveDraft } from '../lib/config-draft'
import { activeControl, focusBack } from '../lib/focus-return'
import { fileDrifted } from '../lib/hub-health'
import type { Certificate, CheckResult, Impact, Problem } from '../types/hub'
import { useSessionStore } from '../stores/session'

const CHECK_DELAY_MS = 800
const DRAFT_DELAY_MS = 1000
const NOTICE_MS = 6000

const { t } = useI18n()
const hub = useHubConfig()
const { view, loading, error, load, check, apply, resolveDrift, schema: fetchSchema } = hub
provide(hubConfigKey, hub)

// CodeMirror is big: it loads with the editor, only on this route.
const editorFailed = shallowRef(false)
const YamlEditor = defineAsyncComponent({
  loader: () => import('../components/config/YamlEditor.vue').then((m) => m.default),
  onError(_err, _retry, fail) {
    editorFailed.value = true
    fail()
  },
})
const editor = shallowRef<{ focusLine(line: number): void } | null>(null)
const editorReady = shallowRef(false)

// Phones get a read-only editor; 600 px is the next step on the ladder.
const phone = useMediaQuery('(max-width: 599px)')

const text = shallowRef('')
const problems = ref<Problem[]>([])
const checkState = shallowRef<CheckState>('idle')
const names = shallowRef<string[]>([])
const schema = shallowRef<object | null>(null)

const liveId = computed(() => view.value?.live?.id ?? null)
const isDraft = computed(() => view.value !== null && text.value !== view.value.custom_yaml)

// ── Checks ──
let checkTimer: ReturnType<typeof setTimeout> | null = null
/** Set on unmount: a check or names parse still in flight then changes nothing. */
let gone = false

/** Names for the editor's completion. The YAML parser comes in lazily, like the editor. */
async function refreshNames(current: string) {
  const [{ collectNames }, { customKinds }] = await Promise.all([import('../lib/config-names'), import('../forms/custom-items')])
  if (gone) return
  names.value = collectNames(current, view.value?.main_yaml ?? '')
  kinds.value = customKinds(current)
}

const checkError = shallowRef('')
/** The newest check this view started (the editor's), until it settles. */
let inFlight: Promise<unknown> | null = null

async function runCheck(): Promise<CheckResult | null> {
  const current = text.value
  refreshNames(current).catch(() => {})
  checkState.value = 'checking'
  const run = check(current)
  inFlight = run
  const settled = () => {
    if (inFlight === run) inFlight = null
  }
  run.then(settled, settled)
  try {
    const result = await run
    if (gone) return null
    problems.value = result.problems
    checkState.value = result.problems.length || !result.ok ? 'problems' : 'ok'
    return result
  } catch (e) {
    // A newer check replaced this one; its answer is the one that counts.
    if (gone || (e instanceof DOMException && e.name === 'AbortError')) return null
    checkError.value = e instanceof Error ? e.message : String(e)
    checkState.value = 'error'
    return null
  }
}

function scheduleCheck() {
  if (checkTimer) clearTimeout(checkTimer)
  checkTimer = setTimeout(() => {
    checkTimer = null
    void runCheck()
  }, CHECK_DELAY_MS)
}

// ── Drafts ──
let draftTimer: ReturnType<typeof setTimeout> | null = null
/** A draft from an earlier visit, waiting for "Restore draft" or "Discard". */
const draftOffer = shallowRef<string | null>(null)
const confirmingDiscard = shallowRef(false)
const keepButton = shallowRef<HTMLButtonElement | null>(null)
const discardButton = shallowRef<HTMLButtonElement | null>(null)

function saveDraftNow() {
  if (draftTimer) clearTimeout(draftTimer)
  draftTimer = null
  // Until the offered draft is restored or discarded, keep it as it is.
  if (draftOffer.value !== null || !view.value) return
  if (isDraft.value) saveDraft(liveId.value, text.value)
  else clearDraft(liveId.value)
}

function scheduleDraftSave() {
  if (draftTimer) clearTimeout(draftTimer)
  draftTimer = setTimeout(saveDraftNow, DRAFT_DELAY_MS)
}

function onEdit(value: string) {
  text.value = value
  scheduleCheck()
  scheduleDraftSave()
}

function restoreDraft() {
  const draft = draftOffer.value
  if (draft === null) return
  tab.value = 'custom'
  draftOffer.value = null
  confirmingDiscard.value = false
  onEdit(draft)
}

async function askDiscard() {
  confirmingDiscard.value = true
  await nextTick()
  keepButton.value?.focus()
}

async function keepDraft() {
  confirmingDiscard.value = false
  await nextTick()
  discardButton.value?.focus()
}

function discardDraft() {
  clearDraft(liveId.value)
  draftOffer.value = null
  confirmingDiscard.value = false
}

// ── Notice ──
// A short success note in the status strip (aria-live), not a toast system.
const notice = shallowRef<string | null>(null)
let noticeTimer: ReturnType<typeof setTimeout> | null = null

function say(message: string) {
  notice.value = message
  if (noticeTimer) clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => (notice.value = null), NOTICE_MS)
}

/** The live custom text the editor was last in step with: lets a new live revision replace an untouched editor. */
let syncedCustom = ''

/** Follow the live revision when the editor holds no edits of its own. */
function followLive() {
  if (!view.value) return
  if (text.value === syncedCustom) text.value = view.value.custom_yaml
  syncedCustom = view.value.custom_yaml
}

// ── Review and apply ──
const dialog = useReviewDialog()
// Rows written here can be adopted into forms on their page: a link to each page the hub offers
// whose kinds the editor's text holds.
const MANAGE_PAGES = [
  { page: 'listeners', kinds: ['server', 'tun'] },
  { page: 'exits', kinds: ['client_group'] },
  { page: 'routing', kinds: ['rule_group', 'rule_source_group', 'dns_group'] },
  { page: 'certificates', kinds: ['certificate_source', 'pem'] },
  { page: 'global', kinds: ['global_settings', 'cache_file'] },
] as const
/** The kinds of the editor text's items, parsed with the names (lazily, as the editor). */
const kinds = shallowRef<Set<string>>(new Set())
const manageLinks = computed(() => {
  const features = useSessionStore().features
  return MANAGE_PAGES.filter(({ page, kinds: k }) => features.includes(`forms-${page}`) && k.some((x) => kinds.value.has(x))).map((p) => p.page)
})
const candidate = shallowRef('')
const impact = shallowRef<Impact | null>(null)
const outOfDate = shallowRef<Certificate[]>([])
const starting = shallowRef(false)
type HistoryHandle = { refresh(): Promise<void> }
let historyPanel = null as HistoryHandle | null

const applyBlock = computed<'drift' | 'phone' | 'checking' | 'unchanged' | null>(() => {
  if (view.value?.drift) return 'drift'
  if (phone.value) return 'phone'
  if (starting.value || checkState.value === 'checking') return 'checking'
  if (view.value && text.value === view.value.custom_yaml) return 'unchanged'
  return null
})
const applyReason = computed(() => (applyBlock.value ? t(`config.apply.blocked${applyBlock.value[0].toUpperCase()}${applyBlock.value.slice(1)}`) : undefined))

function showProblems() {
  tab.value = 'custom'
}

/**
 * What opened the review: Apply, recorded before it disables itself for the check. When the
 * dialog closes, however it closes, focus goes back there, or to the page's heading once Apply
 * has nothing left to apply (the 2026-11-07 retest found it on <body>).
 */
let applyOpener: HTMLElement | null = null
watch(
  () => dialog.open.value,
  async (open) => {
    if (open) return
    const back = applyOpener
    applyOpener = null
    await nextTick()
    if (!gone) focusBack(back, () => document.querySelector<HTMLElement>('.config-view .page-title'))
  },
)

async function startApply() {
  if (applyBlock.value) return
  applyOpener = activeControl()
  starting.value = true
  if (checkTimer) {
    clearTimeout(checkTimer)
    checkTimer = null
  }
  try {
    const result = await runCheck()
    if (gone) return
    if (!result) {
      if (checkState.value === 'error') say(t('config.apply.checkError', { message: checkError.value }))
      return
    }
    if (!result.ok || result.problems.length) {
      showProblems()
      return
    }
    candidate.value = text.value
    impact.value = result.impact
    outOfDate.value = result.certificates
    dialog.show()
  } finally {
    starting.value = false
  }
}

const appliedNotice = (res: ApplyResponse) =>
  res.result?.outcome === 'unchanged'
    ? t('config.outcome.unchanged')
    : t('config.outcome.applied', { id: res.result?.revision?.id ?? liveId.value ?? '' })

const RECHECK_TRIES = 3

/**
 * The confirm-time check. A newer check superseding it (AbortError) just means "ask again":
 * up to three tries. Only another check from this view can supersede it, so when the tries
 * run out, the dialog keeps checking and waits for that newest check before asking again,
 * up to three such waits. With nothing newer in flight, or the waits spent, the check was
 * interrupted. Null: the view unmounted meanwhile.
 */
async function recheck(candidateText: string): Promise<CheckResult | null> {
  let waits = 0
  for (let tries = 1; ; tries++) {
    try {
      return await check(candidateText)
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) throw e
      if (tries < RECHECK_TRIES) continue
      const newer = inFlight
      if (!newer || waits >= RECHECK_TRIES) throw new CheckInterruptedError()
      waits++
      await newer.catch(() => {})
      if (gone) return null
      tries = 0
    }
  }
}

async function confirmApply(message: string) {
  const mine = candidate.value
  const oldId = liveId.value
  const res = await dialog.submit(async () => {
    // The text is checked once more on the way: a stale or superseded check can't slip through.
    const again = await recheck(mine)
    if (gone || !again) return null
    if (again.impact) impact.value = again.impact
    if (!again.ok || again.problems.length) return { status: 422, problems: again.problems } as ApplyResponse
    dialog.phase.value = 'reloading'
    return apply(mine, message || undefined)
  })
  if (gone || !res) return
  void historyPanel?.refresh()
  switch (res.status) {
    case 200:
    case 202:
      // The text is live now (202: probably); its draft is spent.
      clearDraft(oldId)
      clearDraft(liveId.value)
      draftOffer.value = null
      confirmingDiscard.value = false
      followLive()
      void runCheck()
      if (res.status === 200) {
        dialog.close()
        say(appliedNotice(res))
      }
      break
    case 409:
      if (res.result?.outcome === 'check_failed') {
        problems.value = res.result.problems
        checkState.value = 'problems'
        showProblems()
      }
      break
    case 422:
      problems.value = res.problems ?? []
      checkState.value = 'problems'
      showProblems()
      dialog.close()
      break
    case 423:
      // The file drifted under us: the reloaded view shows the banner.
      dialog.close()
      await load()
      break
  }
}

/** The stale editor chose "Load it": keep the user's text as a draft against the new live revision. */
async function loadLiveKeeping(keep: string | null) {
  const oldId = liveId.value
  await load()
  if (gone || !view.value) return
  const custom = view.value.custom_yaml
  clearDraft(oldId)
  text.value = custom
  syncedCustom = custom
  if (keep !== null && keep !== custom) {
    saveDraft(liveId.value, keep)
    draftOffer.value = keep
  } else {
    draftOffer.value = loadDraft(liveId.value)
    if (draftOffer.value === custom) draftOffer.value = null
  }
  void runCheck()
  void historyPanel?.refresh()
}

function onApplyLoadLive() {
  const keep = candidate.value
  dialog.close()
  void loadLiveKeeping(keep)
}

/** A restore from History answered. The dialog shows anything but success. */
function onRestored(res: ApplyResponse) {
  if (res.status === 200 || res.status === 202) {
    followLive()
    void runCheck()
    if (res.status === 200) say(appliedNotice(res))
  } else if (res.status === 423) {
    void load()
  }
}

// ── Drift ──
const driftBusy = shallowRef(false)
const driftError = shallowRef<string | null>(null)
// The file changed, or was put right elsewhere, while this page was open.
watch(fileDrifted, (drift) => driftBusy.value || hub.noteDrift(drift))

async function resolveDriftWith(how: 'import' | 'overwrite') {
  driftBusy.value = true
  driftError.value = null
  try {
    const res = await resolveDrift(how)
    if (gone) return
    if (res.status === 409 && !res.result) {
      // "No drift": the file is already in step. Pick up the cleared flag.
      await load()
      say(t('config.driftNone'))
    } else if (res.result && (res.status === 200 || res.status === 202)) {
      followLive()
      void runCheck()
      void historyPanel?.refresh()
      if (res.status === 202) say(t('config.outcome.unconfirmed'))
      else say(res.result.revision ? appliedNotice(res) : t('config.outcome.unchanged'))
    } else if (res.result) {
      // shoes refused it (check, reload or start): the drift stands, and History has the run.
      void load()
      void historyPanel?.refresh()
      const r = res.result
      driftError.value = r.shoes_message ?? r.problems[0]?.message ?? r.outcome
    } else {
      // 422: the file breaks the panel's rules. Overwrite is still there.
      driftError.value = res.problems?.[0]?.message ?? res.message ?? `HTTP ${res.status}`
    }
  } catch (e) {
    if (!gone) driftError.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (!gone) driftBusy.value = false
  }
}

// ── Tabs ──
// The page's three views: what runs, the YAML written by hand, and every change so far.
type Tab = 'running' | 'custom' | 'history'
const TABS: Tab[] = ['running', 'custom', 'history']
const tab = shallowRef<Tab>('running')
const tabButtons = ref<HTMLButtonElement[]>([])

function onTabKey(e: KeyboardEvent) {
  const step = ({ ArrowRight: 1, ArrowLeft: -1 } as Record<string, number>)[e.key]
  const edge = ({ Home: 0, End: TABS.length - 1 } as Record<string, number>)[e.key]
  if (step === undefined && edge === undefined) return
  e.preventDefault()
  const next = edge ?? (TABS.indexOf(tab.value) + step + TABS.length) % TABS.length
  tab.value = TABS[next]
  tabButtons.value[next]?.focus()
}

async function editCustom() {
  tab.value = 'custom'
  await nextTick()
  tabButtons.value[TABS.indexOf('custom')]?.focus()
}

function jump(line: number) {
  editor.value?.focusLine(line)
}

onMounted(async () => {
  fetchSchema()
    .then((s) => (schema.value = s))
    // Without the schema the editor still works, just without hints.
    .catch(() => {})
  await load()
  if (!view.value) return
  text.value = view.value.custom_yaml
  syncedCustom = view.value.custom_yaml
  const draft = loadDraft(liveId.value)
  if (draft !== null && draft !== view.value.custom_yaml) draftOffer.value = draft
  // Someone who writes YAML by hand lands in it; everyone else on what runs.
  if (view.value.custom_yaml.trim() || draftOffer.value !== null) tab.value = 'custom'
  void runCheck()
})

onBeforeUnmount(() => {
  gone = true
  if (checkTimer) clearTimeout(checkTimer)
  if (noticeTimer) clearTimeout(noticeTimer)
  // Leaving within a second of typing must not lose the edit.
  if (draftTimer) saveDraftNow()
})
</script>

<template>
  <div class="config-view">
    <div class="page-header">
      <h1 class="page-title">{{ t('config.title') }}</h1>
      <p class="page-subtitle">{{ t('config.subtitle') }}</p>
      <div v-if="manageLinks.length" class="manage-links">
        <RouterLink v-for="page in manageLinks" :key="page" class="manage-link touch-target" :to="{ name: page }" :data-test="`manage-${page}`">{{ t(`config.manage.${page}`) }}</RouterLink>
      </div>
    </div>

    <p v-if="error" class="error-banner" role="alert">{{ t('config.loadError', { message: error }) }}</p>
    <DataCard v-else-if="!view">
      <p class="state" role="status">{{ loading ? t('config.loading') : '' }}</p>
    </DataCard>

    <template v-else>
      <ConfigStatusStrip
        class="config-strip"
        :live="view.live"
        :check="checkState"
        :problem-count="problems.length"
        :draft="isDraft"
        :notice="notice"
      >
        <template #actions>
          <span class="apply-wrap" :title="applyReason">
            <button
              type="button"
              class="ui-btn ui-btn--tinted"
              :disabled="applyBlock !== null"
              :aria-describedby="applyReason ? 'apply-reason' : undefined"
              data-test="apply"
              @click="startApply"
            >
              {{ starting ? t('config.apply.checking') : t('config.apply.button') }}
            </button>
            <small v-if="applyReason" id="apply-reason" class="apply-reason" data-test="apply-reason">{{ applyReason }}</small>
          </span>
        </template>
      </ConfigStatusStrip>

      <DriftBanner v-if="view.drift" :live-id="liveId" :busy="driftBusy" :error="driftError" @resolve="resolveDriftWith" />

      <div
        v-if="draftOffer !== null"
        class="draft-banner"
        data-test="draft-banner"
        role="region"
        :aria-label="t('config.draft.region')"
      >
        <template v-if="!confirmingDiscard">
          <p class="draft-text">{{ t('config.draft.found') }}</p>
          <div class="draft-actions">
            <button type="button" class="ui-btn ui-btn--tinted" @click="restoreDraft">
              {{ t('config.draft.restore') }}
            </button>
            <button ref="discardButton" type="button" class="ui-btn ui-btn--danger" @click="askDiscard">
              {{ t('config.draft.discard') }}
            </button>
          </div>
        </template>
        <div v-else class="draft-confirm" data-test="draft-confirm">
          <p class="draft-text">{{ t('config.draft.confirm') }}</p>
          <div class="draft-actions">
            <button type="button" class="ui-btn ui-btn--destructive" @click="discardDraft">
              {{ t('config.draft.confirmDiscard') }}
            </button>
            <button ref="keepButton" type="button" class="ui-btn" @click="keepDraft">
              {{ t('config.draft.keep') }}
            </button>
          </div>
        </div>
      </div>

      <div class="tabs" role="tablist" :aria-label="t('config.views.label')" @keydown="onTabKey">
        <button
          v-for="id in TABS"
          :id="`config-tab-${id}`"
          :key="id"
          ref="tabButtons"
          type="button"
          role="tab"
          class="tab"
          :aria-selected="tab === id"
          :aria-controls="`config-panel-${id}`"
          :tabindex="tab === id ? 0 : -1"
          :data-test="`tab-${id}`"
          @click="tab = id"
        >
          {{ t(`config.views.${id}`) }}
          <span v-if="id === 'custom' && problems.length" class="tab-count" data-test="tab-problems">{{ t('config.views.problems', { n: problems.length }, problems.length) }}</span>
          <span v-else-if="id === 'custom' && isDraft" class="tab-count tab-count--draft">{{ t('config.strip.draft') }}</span>
        </button>
      </div>

      <div
        v-show="tab === 'running'"
        id="config-panel-running"
        class="tab-panel"
        role="tabpanel"
        aria-labelledby="config-tab-running"
        tabindex="-1"
      >
        <DataCard :title="t('config.views.running')">
          <RunningConfig
            :rendered="view.rendered_yaml"
            :main="view.main_yaml"
            :managed="view.managed"
            :custom="view.custom_yaml"
            @edit-custom="editCustom"
          />
        </DataCard>
      </div>

      <div
        v-show="tab === 'custom'"
        id="config-panel-custom"
        class="tab-panel"
        role="tabpanel"
        aria-labelledby="config-tab-custom"
        tabindex="-1"
      >
        <p v-if="phone" class="config-note" data-test="phone-note">{{ t('config.phoneReadOnly') }}</p>
        <div class="config-grid">
          <DataCard class="editor-card" :title="t('config.editor.title')">
            <p class="editor-intro" :class="{ 'editor-intro--empty': !text.trim() }" data-test="editor-intro">
              {{ text.trim() ? t('config.editor.intro') : t('config.editor.empty') }}
            </p>
            <div class="editor-frame">
              <p v-if="editorFailed" class="state state-error" role="alert">{{ t('config.editor.loadError') }}</p>
              <template v-else>
                <YamlEditor
                  ref="editor"
                  :model-value="text"
                  :readonly="phone"
                  :problems="problems"
                  :schema="schema"
                  :names="names"
                  @update:model-value="onEdit"
                  @ready="editorReady = true"
                />
                <p v-if="!editorReady" class="state editor-loading" role="status">{{ t('config.editor.loading') }}</p>
              </template>
            </div>
          </DataCard>

          <DataCard class="side-card" :title="problems.length ? t('config.tabs.problemsCount', { n: problems.length }) : t('config.tabs.problems')">
            <ProblemsPanel :problems="problems" :pending="checkState === 'checking'" @jump="jump" />
          </DataCard>
        </div>
      </div>

      <div
        v-show="tab === 'history'"
        id="config-panel-history"
        class="tab-panel"
        role="tabpanel"
        aria-labelledby="config-tab-history"
        tabindex="-1"
      >
        <DataCard :title="t('config.views.history')">
          <HistoryPanel
            :ref="(el) => (historyPanel = el as HistoryHandle | null)"
            :live-id="liveId"
            :blocked="view.drift"
            @settled="onRestored"
            @load-live="loadLiveKeeping(isDraft ? text : null)"
          />
        </DataCard>
      </div>

      <ReviewDialog
        :open="dialog.open.value"
        :base="view.custom_yaml"
        :next="candidate"
        :impact="impact"
        :certificates="outOfDate"
        mode="apply"
        :phase="dialog.phase.value"
        :outcome="dialog.outcome.value"
        :error="dialog.error.value"
        :error-kind="dialog.errorKind.value"
        @confirm="confirmApply"
        @close="dialog.close()"
        @load-live="onApplyLoadLive"
      />
    </template>
  </div>
</template>

<style scoped>
.manage-links {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
}

.manage-link {
  font-size: 0.82rem;
  color: var(--accent);
}

.apply-wrap {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 4px 10px;
}

.apply-reason {
  color: var(--text-muted);
  font-size: 0.74rem;
  line-height: 1.3;
}

.config-view {
  display: flex;
  flex-direction: column;
}

.config-strip {
  margin-bottom: 16px;
}

.state {
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.85rem;
}

.state-error {
  color: var(--danger);
}

.config-note {
  margin: 0 0 16px;
  padding: 10px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 0.85rem;
}

.draft-banner {
  --btn-bg: var(--bg-elevated);
  margin-bottom: 16px;
  padding: 12px 16px;
  border: 1px dashed var(--border-accent);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
}

.draft-banner,
.draft-confirm {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 16px;
}

.draft-confirm {
  width: 100%;
}

.draft-text {
  margin: 0;
  flex: 1 1 16rem;
  color: var(--text-primary);
  font-size: 0.85rem;
  line-height: 1.5;
}

.draft-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.config-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  align-items: start;
}

@media (min-width: 1025px) {
  .config-grid {
    grid-template-columns: minmax(0, 1fr) minmax(16rem, 22rem);
  }

  .side-card {
    position: sticky;
    top: 20px;
  }
}

/* Stacked (1024 px and below), the tabs sit under the editor: keep them in reach. */
.editor-frame {
  position: relative;
  height: clamp(18rem, 50vh, 36rem);
}

@media (min-width: 1025px) {
  .editor-frame {
    height: clamp(20rem, 65vh, 48rem);
  }
}

.editor-loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
}

.tabs {
  display: flex;
  gap: 4px;
  margin: 0 0 20px;
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
  overflow-y: hidden;
}

.tab-count {
  margin-left: 6px;
  padding: 1px 7px;
  border: 1px solid currentColor;
  border-radius: 999px;
  color: var(--danger);
  font-family: var(--font-mono);
  font-size: 0.7rem;
  font-weight: 500;
}

.tab-count--draft {
  color: var(--text-muted);
  border-style: dashed;
}

.editor-intro {
  margin: 0 0 12px;
  color: var(--text-secondary);
  font-size: 0.82rem;
  line-height: 1.5;
}

.editor-intro--empty {
  padding: 10px 14px;
  border: 1px dashed var(--border-accent);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
}

.tab {
  position: relative;
  min-height: 40px;
  padding: 8px 12px;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.2s;
}

.tab::after {
  content: '';
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: -1px;
  height: 2px;
  border-radius: 2px;
  background: transparent;
}

.tab:hover {
  color: var(--text-primary);
}

.tab[aria-selected='true'] {
  color: var(--accent);
}

.tab[aria-selected='true']::after {
  background: var(--accent);
}

.tab:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
  border-radius: var(--radius-sm);
}

.tab-panel:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 4px;
  border-radius: var(--radius-sm);
}

.tab-panel {
  min-width: 0;
}

@media (max-width: 768px), (pointer: coarse) {
  .tab {
    min-height: 44px;
  }
}
</style>
