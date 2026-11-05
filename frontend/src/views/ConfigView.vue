<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import DataCard from '../components/common/DataCard.vue'
import ConfigStatusStrip, { type CheckState } from '../components/config/ConfigStatusStrip.vue'
import ProblemsPanel from '../components/config/ProblemsPanel.vue'
import MainYamlPanel from '../components/config/MainYamlPanel.vue'
import { useHubConfig } from '../composables/useHubConfig'
import { useMediaQuery } from '../composables/useMediaQuery'
import { clearDraft, loadDraft, saveDraft } from '../lib/config-draft'
import type { Problem } from '../types/hub'

const CHECK_DELAY_MS = 800
const DRAFT_DELAY_MS = 1000

const { t } = useI18n()
const { view, loading, error, load, check, schema: fetchSchema } = useHubConfig()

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
  const { collectNames } = await import('../lib/config-names')
  if (gone) return
  names.value = collectNames(current, view.value?.main_yaml ?? '')
}

async function runCheck() {
  const current = text.value
  refreshNames(current).catch(() => {})
  checkState.value = 'checking'
  try {
    const result = await check(current)
    if (gone) return
    problems.value = result.problems
    checkState.value = result.problems.length ? 'problems' : 'ok'
  } catch (e) {
    // A newer check replaced this one; its answer is the one that counts.
    if (gone || (e instanceof DOMException && e.name === 'AbortError')) return
    checkState.value = 'error'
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

// ── Tabs ──
type Tab = 'problems' | 'main' | 'history'
const TABS: Tab[] = ['problems', 'main', 'history']
const tab = shallowRef<Tab>('problems')
const tabButtons = ref<HTMLButtonElement[]>([])

const tabLabel = (id: Tab) =>
  id === 'problems' && problems.value.length
    ? t('config.tabs.problemsCount', { n: problems.value.length })
    : t(`config.tabs.${id}`)

function onTabKey(e: KeyboardEvent) {
  const step = ({ ArrowRight: 1, ArrowLeft: -1 } as Record<string, number>)[e.key]
  const edge = ({ Home: 0, End: TABS.length - 1 } as Record<string, number>)[e.key]
  if (step === undefined && edge === undefined) return
  e.preventDefault()
  const next = edge ?? (TABS.indexOf(tab.value) + step + TABS.length) % TABS.length
  tab.value = TABS[next]
  tabButtons.value[next]?.focus()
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
  const draft = loadDraft(liveId.value)
  if (draft !== null && draft !== view.value.custom_yaml) draftOffer.value = draft
  void runCheck()
})

onBeforeUnmount(() => {
  gone = true
  if (checkTimer) clearTimeout(checkTimer)
  // Leaving within a second of typing must not lose the edit.
  if (draftTimer) saveDraftNow()
})
</script>

<template>
  <div class="config-view">
    <div class="page-header">
      <h1 class="page-title">{{ t('config.title') }}</h1>
      <p class="page-subtitle">{{ t('config.subtitle') }}</p>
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
      />

      <p v-if="phone" class="config-note" data-test="phone-note">{{ t('config.phoneReadOnly') }}</p>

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

      <div class="config-grid">
        <DataCard class="editor-card" :title="t('config.editor.title')">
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

        <DataCard class="side-card">
          <div class="tabs" role="tablist" :aria-label="t('config.tabs.label')" @keydown="onTabKey">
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
              @click="tab = id"
            >
              {{ tabLabel(id) }}
            </button>
          </div>
          <div
            v-for="id in TABS"
            v-show="tab === id"
            :id="`config-panel-${id}`"
            :key="id"
            class="tab-panel"
            role="tabpanel"
            :aria-labelledby="`config-tab-${id}`"
            tabindex="0"
          >
            <ProblemsPanel
              v-if="id === 'problems'"
              :problems="problems"
              :pending="checkState === 'checking'"
              @jump="jump"
            />
            <MainYamlPanel v-else-if="id === 'main'" :text="view.main_yaml" />
            <!-- History: the revision list arrives with review and apply. -->
          </div>
        </DataCard>
      </div>
    </template>
  </div>
</template>

<style scoped>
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
  border-left: 3px solid var(--text-muted);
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
  margin: -8px 0 16px;
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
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

@media (max-width: 768px), (pointer: coarse) {
  .tab {
    min-height: 44px;
  }
}
</style>
