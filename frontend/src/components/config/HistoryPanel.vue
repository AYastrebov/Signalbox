<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import ReviewDialog from './ReviewDialog.vue'
import { injectHubConfig } from '../../composables/config-context'
import type { ApplyResponse } from '../../composables/useHubConfig'
import { useNow } from '../../composables/useNow'
import { useReviewDialog } from '../../composables/useReviewDialog'
import { activeControl, focusBack } from '../../lib/focus-return'
import { useSessionStore } from '../../stores/session'
import { useSettingsStore } from '../../stores/settings'
import { formatSince } from '../../utils/format'
import type { Impact, ManagedEntry, Revision, RevisionSummary } from '../../types/hub'

const PAGE_SIZE = 25

const api = injectHubConfig()
const props = defineProps<{
  liveId: number | null
  /** The live custom text, the base of every diff and restore. */
  liveCustom: string
  /** Drift is unresolved: restoring would be refused. */
  blocked: boolean
}>()

const emit = defineEmits<{
  /** A restore got an answer (any status); the view reloads and tells the user. */
  settled: [res: ApplyResponse]
  'load-live': []
}>()

const { t } = useI18n()
const settings = useSettingsStore()
const session = useSessionStore()
const now = useNow(1000)

const rows = shallowRef<RevisionSummary[]>([])
const loading = shallowRef(true)
const loadingOlder = shallowRef(false)
const hasMore = shallowRef(false)
const error = shallowRef<string | null>(null)
/** Newest request wins: a refresh must not be overwritten by a slower page. */
let generation = 0
let gone = false

async function loadFirst() {
  const mine = ++generation
  loading.value = true
  try {
    const page = await api.revisions()
    if (gone || mine !== generation) return
    rows.value = page
    hasMore.value = page.length >= PAGE_SIZE
    error.value = null
  } catch (e) {
    if (gone || mine !== generation) return
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (!gone && mine === generation) loading.value = false
  }
}

async function loadOlder() {
  const last = rows.value[rows.value.length - 1]
  if (!last || loadingOlder.value) return
  const mine = generation
  loadingOlder.value = true
  try {
    const page = await api.revisions(last.id)
    if (gone || mine !== generation) return
    rows.value = [...rows.value, ...page]
    hasMore.value = page.length >= PAGE_SIZE
  } catch (e) {
    if (gone || mine !== generation) return
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (!gone) loadingOlder.value = false
  }
}

onMounted(loadFirst)
onBeforeUnmount(() => {
  gone = true
})
// A new live revision means a new row at the top.
watch(() => props.liveId, loadFirst)

// ── View ──
const viewing = shallowRef<Revision | null>(null)
const viewingLoading = shallowRef<number | null>(null)
const actionError = shallowRef<string | null>(null)

async function fetchRevision(id: number): Promise<Revision | null> {
  actionError.value = null
  viewingLoading.value = id
  try {
    return await api.revision(id)
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : String(e)
    return null
  } finally {
    viewingLoading.value = null
  }
}

/** The panel entries a revision added, changed and removed, against the revision before it. */
interface EntryChanges {
  added: string[]
  changed: string[]
  removed: string[]
}
/** `unavailable`: the previous revision couldn't be loaded, so there is nothing to compare with. */
const entryChanges = shallowRef<EntryChanges | 'unavailable' | null>(null)

/**
 * A row's `name` or an exit's `client_group` (the hub's `own_names` order), else `#id`. Not the
 * controller's `inbound-N`: that counts main.yaml's entries first, and a past revision doesn't
 * know main.yaml as it was then.
 */
function entryLabel(r: ManagedEntry): string {
  for (const key of ['name', 'client_group']) {
    const v = r.entry[key]
    if (typeof v === 'string' && v) return v
  }
  return `#${r.id}`
}

function compareManaged(prev: Revision | null, rev: Revision): EntryChanges | null {
  const before = prev?.managed ?? []
  const after = rev.managed ?? []
  const old = new Map(before.map((r) => [r.id, r]))
  const now = new Set(after.map((r) => r.id))
  const out: EntryChanges = {
    added: after.filter((r) => !old.has(r.id)).map(entryLabel),
    changed: after
      .filter((r) => {
        const o = old.get(r.id)
        return o && (o.enabled !== r.enabled || o.note !== r.note || JSON.stringify(o.entry) !== JSON.stringify(r.entry))
      })
      .map(entryLabel),
    removed: before.filter((r) => !now.has(r.id)).map(entryLabel),
  }
  return out.added.length || out.changed.length || out.removed.length ? out : null
}

/**
 * A row's buttons disable themselves while its revision loads, which drops their focus: the
 * button pressed is recorded first, and focus goes back to it (View once the text is in; Diff
 * and Restore when their dialog closes), else to the panel.
 */
let opener: HTMLElement | null = null
const root = shallowRef<HTMLElement | null>(null)
async function restoreFocus(back: HTMLElement | null) {
  await nextTick()
  if (!gone) focusBack(back, () => root.value?.closest<HTMLElement>('[role="tabpanel"]') ?? root.value)
}

async function toggleView(id: number) {
  const back = activeControl()
  try {
    await showView(id)
  } finally {
    void restoreFocus(back)
  }
}

async function showView(id: number) {
  if (viewing.value?.id === id) {
    viewing.value = null
    return
  }
  // The revision before it: the next row down, or the id before when the page ends here.
  // Revision 1 has none, so everything in it is new.
  const at = rows.value.findIndex((r) => r.id === id)
  const prevId = rows.value[at + 1]?.id ?? (id > 1 ? id - 1 : null)
  const [rev, prev] = await Promise.all([
    fetchRevision(id),
    prevId === null ? null : api.revision(prevId).catch(() => 'unavailable' as const),
  ])
  if (gone || !rev) return
  entryChanges.value = prev === 'unavailable' || (prevId !== null && !prev) ? 'unavailable' : compareManaged(prev, rev)
  viewing.value = rev
}

// ── Diff and restore share one dialog ──
const review = useReviewDialog()
const mode = shallowRef<'restore' | 'diff'>('diff')
const target = shallowRef<Revision | null>(null)
/** What restoring `target` does to shoes, from a check run when the dialog opens. */
const restoreImpact = shallowRef<Impact | null>(null)
let checkGeneration = 0

async function openDialog(id: number, as: 'restore' | 'diff') {
  opener = activeControl()
  const rev = await fetchRevision(id)
  if (gone) return
  if (!rev) {
    void restoreFocus(opener)
    opener = null
    return
  }
  target.value = rev
  mode.value = as
  restoreImpact.value = null
  review.show()
  if (as === 'restore') void checkRestore(rev)
}

/** Checks the revision's text so the dialog can say whether shoes reloads or restarts. */
async function checkRestore(rev: Revision) {
  const mine = ++checkGeneration
  review.phase.value = 'checking'
  try {
    const result = await api.check(rev.custom_yaml)
    if (gone || mine !== checkGeneration || target.value !== rev) return
    restoreImpact.value = result.impact
  } catch {
    // No impact to show (a newer check, or the hub didn't answer). The restore itself is checked again by the hub.
  } finally {
    if (!gone && mine === checkGeneration && review.phase.value === 'checking') review.phase.value = 'idle'
  }
}

async function confirmRestore() {
  const rev = target.value
  if (!rev) return
  checkGeneration++
  const res = await review.submit(() => api.restore(rev.id), 'reloading')
  if (gone || !res) return
  if (res.status === 200 || res.status === 423) review.close()
  emit('settled', res)
}

function loadLive() {
  review.close()
  emit('load-live')
}

watch(
  () => review.open.value,
  (open) => {
    if (open) return
    const back = opener
    opener = null
    void restoreFocus(back)
  },
)

// ── Display ──
const SHAPES: Record<string, string> = {
  pending: 'ring-dashed',
  applied: 'dot',
  unconfirmed: 'ring',
  check_failed: 'square',
  rejected: 'square',
  failed_restored: 'triangle',
  interrupted: 'diamond',
}

// Locale keys are camelCase; the hub's outcomes are snake_case.
const OUTCOME_KEYS: Record<string, string> = { check_failed: 'checkFailed', failed_restored: 'failedRestored' }

const when = (r: RevisionSummary) =>
  formatSince(new Date(r.created_at * 1000).toISOString(), now.value, settings.dateFormat)

const byline = (r: RevisionSummary) =>
  t(settings.dateFormat === 'relative' ? 'config.history.by' : 'config.history.byAbsolute', {
    actor: r.actor,
    when: when(r),
  })

const restoreDisabled = (r: RevisionSummary) => props.blocked || r.id === props.liveId
const restoreTitle = computed(() => (props.blocked ? t('config.history.restoreBlocked') : undefined))

defineExpose({ refresh: loadFirst })
</script>

<template>
  <div ref="root" class="history">
    <p v-if="session.features.includes('users')" class="state" data-test="history-users">{{ t('config.history.users') }}</p>
    <p v-if="loading && !rows.length" class="state" role="status">{{ t('config.history.loading') }}</p>
    <p v-else-if="error && !rows.length" class="state state-error" role="alert">
      {{ t('config.history.loadError', { message: error }) }}
    </p>
    <p v-else-if="!rows.length" class="state" data-test="history-empty">{{ t('config.history.empty') }}</p>

    <ul v-else class="rows">
      <li v-for="r in rows" :key="r.id" class="row" data-test="history-row">
        <div class="row-head">
          <span class="row-id">{{ t('config.history.revision', { id: r.id }) }}</span>
          <span v-if="r.id === liveId" class="live-badge">{{ t('config.history.live') }}</span>
          <span class="outcome" :class="`outcome--${r.outcome}`" data-test="history-outcome">
            <span class="shape" :class="`shape--${SHAPES[r.outcome] ?? 'dot'}`" aria-hidden="true" />
            {{ t(`config.history.outcome.${OUTCOME_KEYS[r.outcome] ?? r.outcome}`) }}
          </span>
        </div>
        <p class="row-by">{{ byline(r) }}</p>
        <p v-if="r.message" class="row-message">{{ r.message }}</p>
        <p v-if="r.restored_from !== null" class="row-by">{{ t('config.history.restoredFrom', { id: r.restored_from }) }}</p>
        <p v-if="r.shoes_message" class="row-shoes">{{ r.shoes_message }}</p>

        <div class="row-actions" role="group" :aria-label="t('config.history.actionsLabel', { id: r.id })">
          <button
            type="button"
            class="ui-btn ui-btn--small"
            :aria-pressed="viewing?.id === r.id"
            :disabled="viewingLoading === r.id"
            data-test="history-view"
            @click="toggleView(r.id)"
          >
            {{ t('config.history.view') }}
          </button>
          <button
            type="button"
            class="ui-btn ui-btn--small"
            :disabled="viewingLoading === r.id"
            data-test="history-diff"
            @click="openDialog(r.id, 'diff')"
          >
            {{ t('config.history.diff') }}
          </button>
          <span :title="restoreTitle">
            <button
              type="button"
              class="ui-btn ui-btn--small"
              :disabled="restoreDisabled(r) || viewingLoading === r.id"
              data-test="history-restore"
              @click="openDialog(r.id, 'restore')"
            >
              {{ t('config.history.restore') }}
            </button>
          </span>
        </div>

        <div v-if="viewing?.id === r.id" class="viewer" data-test="history-text">
          <p class="viewer-note">{{ t('config.history.viewing', { id: r.id }) }}</p>
          <p v-if="entryChanges === 'unavailable'" class="viewer-note" data-test="history-entries-unavailable">{{ t('config.history.entriesUnavailable') }}</p>
          <ul v-else-if="entryChanges" class="viewer-entries" data-test="history-entries" :aria-label="t('config.history.entries')">
            <li v-for="kind in (['added', 'changed', 'removed'] as const)" v-show="entryChanges[kind].length" :key="kind">
              {{ t(`config.history.entry.${kind}`, { list: entryChanges[kind].join(', ') }, entryChanges[kind].length) }}
            </li>
          </ul>
          <pre class="viewer-pre" tabindex="0" :aria-label="t('config.history.viewing', { id: r.id })">{{ viewing.custom_yaml }}</pre>
        </div>
      </li>
    </ul>

    <p v-if="actionError" class="state state-error" role="alert">
      {{ t('config.history.loadError', { message: actionError }) }}
    </p>
    <p v-if="error && rows.length" class="state state-error" role="alert">
      {{ t('config.history.loadError', { message: error }) }}
    </p>

    <button
      v-if="hasMore"
      type="button"
      class="ui-btn ui-btn--ghost older"
      :disabled="loadingOlder"
      data-test="history-older"
      @click="loadOlder"
    >
      {{ loadingOlder ? t('config.history.olderLoading') : t('config.history.older') }}
    </button>

    <ReviewDialog
      :open="review.open.value"
      :base="liveCustom"
      :next="target?.custom_yaml ?? ''"
      :impact="mode === 'restore' ? restoreImpact : null"
      :mode="mode"
      :phase="review.phase.value"
      :outcome="review.outcome.value"
      :error="review.error.value"
      :error-kind="review.errorKind.value"
      :revision-id="target?.id ?? null"
      @confirm="confirmRestore"
      @close="review.close()"
      @load-live="loadLive"
    />
  </div>
</template>

<style scoped>
.history {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.state {
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.85rem;
  line-height: 1.5;
}

.viewer-entries {
  margin: 0 0 8px;
  padding-left: 1.1rem;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.state-error {
  color: var(--danger);
}

.rows {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 0;
  border-bottom: 1px solid var(--border);
}

.row:first-child {
  padding-top: 0;
}

.row-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
}

.row-id {
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.8rem;
  font-weight: 500;
}

.live-badge,
.outcome {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 1px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 0.68rem;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.live-badge {
  border-color: var(--border-accent);
  color: var(--accent);
}

.outcome--check_failed,
.outcome--rejected,
.outcome--failed_restored {
  border-color: var(--danger-border);
  color: var(--danger);
}

.shape {
  flex: none;
  width: 8px;
  height: 8px;
  background: currentColor;
}

.shape--dot {
  border-radius: 50%;
}

.shape--ring {
  border: 1.5px solid currentColor;
  border-radius: 50%;
  background: transparent;
}

.shape--ring-dashed {
  border: 1.5px dashed currentColor;
  border-radius: 50%;
  background: transparent;
}

.shape--square {
  border-radius: 1px;
}

.shape--triangle {
  clip-path: polygon(50% 0, 100% 100%, 0 100%);
}

.shape--diamond {
  transform: rotate(45deg) scale(0.85);
}

.row-by,
.row-message,
.row-shoes {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.45;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.row-message {
  color: var(--text-primary);
}

.row-shoes {
  font-family: var(--font-mono);
  font-size: 0.74rem;
}

.row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
}

.viewer {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 6px;
}

.viewer-note {
  margin: 0;
  color: var(--text-muted);
  font-size: 0.74rem;
}

.viewer-pre {
  margin: 0;
  max-height: 16rem;
  padding: 10px 12px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.74rem;
  line-height: 1.6;
}

.viewer-pre:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.older {
  align-self: flex-start;
}
</style>
