<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ApplyResponse } from '../../composables/useHubConfig'
import type { ReviewPhase } from '../../composables/useReviewDialog'
import { FAILED_OUTCOMES, outcomeKey as keyOf, outcomeText as applyOutcomeText, shoesMessage } from '../../lib/apply-outcome'
import { copyText } from '../../lib/clipboard'
import { settingKey, settingNames, type ChangeSummary } from '../../forms/change-summary'
import type { Certificate, Impact } from '../../types/hub'
import { formatDay } from '../../utils/format'

const props = withDefaults(
  defineProps<{
    open: boolean
    /** The live custom text. */
    base: string
    /** The candidate: the editor's text, or the revision being restored or compared. */
    next: string
    impact: Impact | null
    /** The certificates the change is about that are outside their dates: shoes takes them, and nobody can connect (spec 36). */
    certificates?: Certificate[]
    /** `reload`: shoes reloads the live file (no diff, no message, no revision). */
    mode: 'apply' | 'restore' | 'diff' | 'reload'
    phase?: ReviewPhase
    outcome?: ApplyResponse | null
    /** A request error (not an outcome): shown above the buttons. */
    error?: string | null
    /** `interrupted`: `error` is an interrupted confirm-time check, translated here. */
    errorKind?: 'interrupted' | null
    revisionId?: number | null
    /** Overrides the mode's title (the Listeners page names the change: "Delete listener edge"). */
    title?: string | null
    /**
     * What the diff shows: the custom text (the Config page's Apply) or the rendered
     * `panel.shoes.yaml`, managed rows and custom text (the entries pages, History). The panel
     * file's secrets are hidden until the operator shows them; for the Config page's Apply the
     * editor beside the dialog shows the same text in full, so hiding it there would protect nothing.
     */
    file?: 'custom' | 'panel'
    /**
     * A change to an entry others use (its warning is in the `notes` slot): the checkbox's
     * sentence, which the operator ticks before Apply enables. The notes stay beside a refusal.
     */
    acknowledge?: string | null
    /** Why shoes refuses the change, when the hub's check said so: there's nothing to apply. */
    refusal?: string[]
    /**
     * An entries page's change in words (spec 35): shown first, with the diff and the message
     * behind "Show changes". The Config page and History pass none: there the diff is the change.
     */
    summary?: ChangeSummary | null
  }>(),
  { refusal: () => [], certificates: () => [], phase: 'idle', outcome: null, error: null, errorKind: null, revisionId: null, title: null, file: 'custom', acknowledge: null, summary: null },
)

const emit = defineEmits<{
  confirm: [message: string]
  close: []
  'load-live': []
}>()

const { t, te } = useI18n()

/**
 * An entries page's apply leads with what changes and what applying does; the diff of
 * panel.shoes.yaml and the message wait behind "Show changes" (spec 35, "Summary first").
 */
const folded = computed(() => props.file === 'panel' && props.mode === 'apply')
const changesOpen = shallowRef(false)
const SUMMARY_MAX = 5
/** A setting's name as its form labels it; null for a key no form has (a map's key, such as a server name). */
const fieldLabel = (key: string) => (te(settingKey(key)) ? t(settingKey(key)) : null)
const summaryText = computed(() => {
  const s = props.summary
  if (!s) return ''
  if (s.added) return t('config.review.summary.added', s.added)
  const names = settingNames(s.changed ?? [], fieldLabel)
  if (!names.length) return ''
  const list = names.slice(0, SUMMARY_MAX).join(', ')
  const more = names.length - SUMMARY_MAX
  return more > 0 ? t('config.review.summary.changedMore', { list, n: more }, more) : t('config.review.summary.changed', { list })
})

// CodeMirror comes with the diff, not with the page.
const diffFailed = shallowRef(false)
const diffReady = shallowRef(false)
const DiffView = defineAsyncComponent({
  loader: () => import('./DiffView.vue').then((m) => m.default),
  onError(_err, _retry, fail) {
    diffFailed.value = true
    fail()
  },
})

// The secret rule reads the forms' registry: a lazy chunk that the entries pages and the Config
// page's Running config load, never the entry chunk.
type MaskSecrets = typeof import('../../forms/secrets').maskSecrets
const maskSecrets = shallowRef<MaskSecrets | null>(null)
const revealed = shallowRef(false)
const masking = computed(() => props.file === 'panel')
const masked = computed(() =>
  masking.value && maskSecrets.value ? maskSecrets.value(props.base, props.next, (n) => t('config.review.secretToken', { n })) : null,
)
/** The diff's two sides: masked unless the operator shows the secrets. */
const shown = computed(() =>
  !masking.value || (revealed.value && maskSecrets.value) ? { base: props.base, next: props.next } : masked.value,
)
const hasSecrets = computed(() => (masked.value?.hidden ?? 0) > 0)
const diffTitle = computed(() => t(masking.value ? 'config.review.diffPanel' : 'config.review.diffLabel'))

watch(
  () => props.open && masking.value,
  (need) => {
    if (!need || maskSecrets.value) return
    // Two steps: a chunk gone after an upgrade resolves to undefined (lib/app-update.ts), and
    // reading it must land in the failure branch too.
    import('../../forms/secrets')
      .then((m) => m.maskSecrets)
      .then(
        (fn) => (maskSecrets.value = fn),
        () => (diffFailed.value = true),
      )
  },
  { immediate: true },
)

const dialog = shallowRef<HTMLDialogElement | null>(null)
const heading = shallowRef<HTMLElement | null>(null)
const message = shallowRef('')
const acknowledged = shallowRef(false)
const confirmable = computed(() => props.mode !== 'diff' && !props.refusal.length)
const copyState = shallowRef<'idle' | 'copied' | 'failed'>('idle')

const busy = computed(() => props.phase === 'checking' || props.phase === 'reloading')
const result = computed(() => props.outcome?.result ?? null)
const same = computed(() => props.base === props.next)

const title = computed(() =>
  props.title ??
  t(`config.review.title${{ apply: 'Apply', restore: 'Restore', diff: 'Diff', reload: 'Apply' }[props.mode]}`, { id: props.revisionId ?? '' }),
)

const phaseText = computed(() => (props.phase === 'idle' ? '' : t(`config.review.phase.${props.phase}`)))

const impactText = computed(() => {
  const kind = props.impact?.kind
  if (!kind) return ''
  return t(`config.impact.${kind}`)
})
const downloadsText = computed(() => (props.impact?.downloads ? t('config.impact.downloads') : ''))
const droppedText = computed(() =>
  props.impact?.dropped.length ? t('config.impact.dropped', { list: props.impact.dropped.join(', ') }) : '',
)

const certificateTexts = computed(() =>
  props.certificates.map((c) => {
    const early = c.state === 'not_yet'
    const name = c.names[0] ?? c.entry?.name ?? c.path ?? t('common.health.certificate.unnamed')
    return t(`config.review.certificate.${early ? 'notYet' : 'expired'}`, { name, day: formatDay((early ? c.not_before : c.not_after) ?? 0) })
  }),
)

/** Which sentence a finished request gets, or null while the dialog is still asking. */
const outcomeKey = computed(() => (props.outcome ? keyOf(props.outcome) : null))

/** A reload's own words for the outcomes that differ from an apply's: nothing was written. */
const RELOAD_KEYS = new Set(['applied', 'unconfirmed', 'rejected', 'failedRestored', 'checkFailed'])

const outcomeText = computed(() => {
  const o = props.outcome
  if (!o || !outcomeKey.value) return ''
  if (props.mode === 'reload' && RELOAD_KEYS.has(outcomeKey.value))
    return t(`config.reloadOutcome.${outcomeKey.value}`, { message: shoesMessage(o) })
  return applyOutcomeText(o)
})

const outcomeProblems = computed(() => (outcomeKey.value === 'checkFailed' ? (result.value?.problems ?? []) : []))
const failed = computed(() => !!outcomeKey.value && FAILED_OUTCOMES.has(outcomeKey.value))

watch(
  () => props.open,
  async (isOpen) => {
    const el = dialog.value
    if (!el) return
    if (isOpen) {
      message.value = ''
      acknowledged.value = false
      copyState.value = 'idle'
      diffReady.value = false
      revealed.value = false
      changesOpen.value = false
      if (!el.open) {
        if (typeof el.showModal === 'function') el.showModal()
        else el.setAttribute('open', '')
      }
      await nextTick()
      heading.value?.focus()
    } else if (el.open) {
      if (typeof el.close === 'function') el.close()
      else el.removeAttribute('open')
    }
  },
  { flush: 'post' },
)

// When the dialog stays open on an outcome (a refusal, an unconfirmed reload, a reload's own
// result), Apply is gone and focus would sit on <body> inside the modal: move it to the heading,
// as on opening, so the outcome is read from the top and Tab reaches Close.
watch(
  () => props.open && !!outcomeKey.value,
  async (shown) => {
    if (!shown) return
    await nextTick()
    const el = dialog.value
    if (el?.open && !el.contains(document.activeElement)) heading.value?.focus()
  },
  { flush: 'post' },
)

function onCancel(e: Event) {
  // Escape: never in the middle of a request.
  e.preventDefault()
  if (!busy.value) emit('close')
}

function onNativeClose() {
  if (props.open) emit('close')
}

async function copyMine() {
  copyState.value = (await copyText(props.next)) ? 'copied' : 'failed'
}

function confirm() {
  if (!confirmable.value || (props.acknowledge && !acknowledged.value)) return
  emit('confirm', message.value.trim())
}
</script>

<template>
  <dialog
    ref="dialog"
    class="review-dialog"
    aria-labelledby="review-title"
    :aria-busy="busy"
    @cancel="onCancel"
    @close="onNativeClose"
  >
    <div v-if="open" class="review">
      <h2 id="review-title" ref="heading" class="review-title" tabindex="-1">{{ title }}</h2>

      <template v-if="outcome && outcomeKey">
        <p
          class="review-outcome"
          :class="{ 'review-outcome--failed': failed }"
          :data-test="`outcome-${outcomeKey}`"
          role="status"
        >
          <span class="outcome-shape" aria-hidden="true" />
          <span>{{ outcomeText }}</span>
        </p>
        <!-- A refusal keeps what the review warned of: the entries that use what was changed. -->
        <slot v-if="failed" name="notes" />
        <ul v-if="outcomeProblems.length" class="review-problems" data-test="outcome-problems">
          <li v-for="(p, i) in outcomeProblems" :key="i">
            {{ p.line ? t('config.review.problemLine', { n: p.line, message: p.message }) : p.message }}
          </li>
        </ul>
        <p v-if="copyState !== 'idle'" class="review-note" role="status" data-test="copy-state">
          {{ copyState === 'copied' ? t('config.staleCopied') : t('config.staleCopyFailed') }}
        </p>
        <div class="review-actions review-actions--sticky">
          <router-link v-if="outcomeKey === 'unconfirmed'" class="ui-btn ui-btn--tinted" :to="{ name: 'logs' }" data-test="open-logs">
            {{ t('config.outcome.openLogs') }}
          </router-link>
          <template v-if="outcomeKey === 'stale'">
            <button type="button" class="ui-btn ui-btn--tinted" data-test="load-live" @click="emit('load-live')">
              {{ t('config.staleLoad') }}
            </button>
            <button v-if="mode === 'apply'" type="button" class="ui-btn" data-test="copy-mine" @click="copyMine">
              {{ t('config.staleCopy') }}
            </button>
          </template>
          <button type="button" class="ui-btn" data-test="close" @click="emit('close')">{{ t('config.review.close') }}</button>
        </div>
      </template>

      <template v-else>
        <p v-if="mode === 'restore'" class="review-note">{{ t('config.review.restoreNote', { id: revisionId ?? '' }) }}</p>
        <p v-if="summaryText" class="review-summary" data-test="summary">{{ summaryText }}</p>
        <div v-if="folded && impactText" class="review-impact" data-test="impact">
          <p>{{ impactText }}</p>
          <p v-if="droppedText">{{ droppedText }}</p>
          <p v-if="downloadsText" data-test="impact-downloads">{{ downloadsText }}</p>
        </div>
        <div v-if="certificateTexts.length" class="review-impact" data-test="review-certificates">
          <p v-for="text in certificateTexts" :key="text">{{ text }}</p>
        </div>
        <slot name="notes" />
        <!-- An entry in use: the warning in the notes has said it, with what to change first. -->
        <div v-if="refusal.length && !acknowledge" class="review-note review-note--error" data-test="refusal">
          <p v-for="text in refusal" :key="text" class="review-refusal">{{ t('config.review.refused', { message: text }) }}</p>
        </div>

        <!-- Folded, the diff and its editor load when asked for. -->
        <component :is="folded ? 'details' : 'div'" :class="folded ? 'review-fold' : 'review-plain'" :open="folded ? changesOpen : undefined" data-test="changes" @toggle="changesOpen = ($event.target as HTMLDetailsElement).open">
        <summary v-if="folded" class="review-fold-summary" data-test="show-changes">{{ t('config.review.showChanges') }}</summary>
        <div :class="folded ? 'review-fold-body' : 'review-plain'">
        <section v-if="mode !== 'reload'" class="review-diff" :aria-label="diffTitle">
          <div class="review-diff-head">
            <h3 class="review-sub" data-test="diff-title">{{ diffTitle }}</h3>
            <button
              v-if="!same && hasSecrets"
              type="button"
              class="ui-btn ui-btn--small"
              data-test="show-secrets"
              :aria-pressed="revealed"
              @click="revealed = !revealed"
            >
              {{ t('config.review.showSecrets') }}
            </button>
          </div>
          <p v-if="same" class="review-note" data-test="diff-none">{{ t(masking ? 'config.review.diffPanelNone' : 'config.review.diffNone') }}</p>
          <p v-else-if="diffFailed" class="review-note review-note--error" role="alert">{{ t('config.review.diffError') }}</p>
          <template v-else>
            <DiffView
              v-if="shown && (!folded || changesOpen)"
              :base="shown.base"
              :next="shown.next"
              :label="diffTitle"
              :unchanged-label="t('config.review.unchangedLines', { n: '$' })"
              :show-all="t('config.review.showAllLines')"
              :fold-all="t('config.review.foldLines')"
              @ready="diffReady = true"
            />
            <p v-if="!diffReady && (!folded || changesOpen)" class="review-note" role="status">{{ t('config.review.diffLoading') }}</p>
          </template>
        </section>

        <div v-if="!folded && mode !== 'diff' && impactText" class="review-impact" data-test="impact">
          <p>{{ impactText }}</p>
          <p v-if="droppedText">{{ droppedText }}</p>
          <p v-if="downloadsText" data-test="impact-downloads">{{ downloadsText }}</p>
        </div>

        <label v-if="mode === 'apply' && confirmable" class="review-message">
          <span>{{ t('config.review.messageLabel') }}</span>
          <input v-model="message" type="text" maxlength="200" autocomplete="off" :disabled="busy" data-test="message" />
          <small>{{ t('config.review.messageHint') }}</small>
        </label>
        </div>
        </component>

        <p v-if="error" class="review-note review-note--error" role="alert" data-test="request-error">
          {{ errorKind === 'interrupted' ? t('config.review.checkInterrupted') : t('config.review.requestError', { message: error }) }}
        </p>

        <!-- The footer stays in view while the diff scrolls (as the outcome's does), so Apply and what
             gates it are never a hunt on a phone. -->
        <div class="review-actions review-actions--sticky">
          <label v-if="acknowledge && confirmable" class="review-ack" data-test="acknowledge">
            <input v-model="acknowledged" type="checkbox" :disabled="busy" />
            <span>{{ acknowledge }}</span>
          </label>
          <button type="button" class="ui-btn" :disabled="busy" data-test="cancel" @click="emit('close')">
            {{ !confirmable ? t('config.review.close') : t('config.review.cancel') }}
          </button>
          <button v-if="confirmable" type="button" class="ui-btn ui-btn--tinted" :disabled="busy || (!!acknowledge && !acknowledged)" data-test="confirm" @click="confirm">
            {{ busy ? phaseText : mode === 'restore' ? t('config.review.confirmRestore') : mode === 'reload' ? t('config.review.confirmReload') : t('config.review.confirmApply') }}
          </button>
        </div>
      </template>
    </div>
    <p class="live-region" role="status" aria-live="polite">{{ phaseText }}</p>
  </dialog>
</template>

<style scoped>
.review-dialog {
  --btn-bg: var(--bg-elevated);
  margin: auto;
  width: min(92vw, 44rem);
  max-height: 90vh;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-card);
}

.review-dialog::backdrop {
  background: var(--scrim);
  backdrop-filter: blur(2px);
}

.review {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 24px;
}

.review-title {
  margin: 0;
  font-size: 1.1rem;
  font-weight: 600;
}

.review-title:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 4px;
  border-radius: var(--radius-sm);
}

.review-sub {
  margin: 0 0 8px;
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 0.7rem;
  font-weight: 500;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.review-diff-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 12px;
  margin-bottom: 8px;
}

.review-diff-head .review-sub {
  margin: 0;
}

@media (max-width: 768px), (pointer: coarse) {
  .review-diff-head .ui-btn {
    min-height: 44px;
  }
}

.review-note,
.review-impact p {
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.85rem;
  line-height: 1.5;
}

.review-note--error {
  color: var(--danger);
}

.review-refusal {
  margin: 0;
  overflow-wrap: anywhere;
}

.review-summary {
  margin: 0;
  font-size: 0.92rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

/* Not folded, the wrappers aren't there for the layout: the diff, the impact and the message stay the dialog's own rows. */
.review-plain {
  display: contents;
}

.review-fold {
  min-width: 0;
  border-top: 1px solid var(--border);
  padding-top: 4px;
}

.review-fold-summary {
  display: flex;
  align-items: center;
  min-height: 44px;
  font-size: 0.85rem;
  font-weight: 500;
  color: var(--text-secondary);
  cursor: pointer;
}

/* The marker a flex summary loses: a chevron that turns down when open (as More options has). */
.review-fold-summary::before {
  content: '';
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  margin: 0 10px 0 2px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  transition: transform 0.2s;
}

.review-fold[open] > .review-fold-summary::before {
  transform: rotate(45deg);
}

@media (prefers-reduced-motion: reduce) {
  .review-fold-summary::before {
    transition: none;
  }
}

.review-fold-summary:hover {
  color: var(--text-primary);
}

.review-fold-summary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}

.review-fold-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 8px 0 4px;
}

.review-impact {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 14px;
  border: 1px solid var(--warning);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
}

.review-impact p {
  color: var(--text-primary);
}

.review-ack {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-height: 44px;
  padding: 10px 0;
  font-size: 0.88rem;
  line-height: 1.5;
  color: var(--text-primary);
  overflow-wrap: anywhere;
  cursor: pointer;
}

.review-ack input {
  flex: none;
  width: 1.15rem;
  height: 1.15rem;
  margin: 0.15em 0 0;
  accent-color: var(--accent);
}

.review-message {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 0.82rem;
  color: var(--text-secondary);
}

.review-message input {
  min-height: 44px;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: var(--font-display);
  font-size: 0.9rem;
}

.review-message small {
  color: var(--text-muted);
  font-size: 0.74rem;
}

.review-outcome {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin: 0;
  padding: 12px 14px;
  border: 1px solid var(--border-accent);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  font-size: 0.9rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

/* A long absolute path in shoes' message wraps inside the box, never past the dialog. */
.review-outcome > span:last-child {
  min-width: 0;
}

.review-outcome--failed {
  border-color: var(--danger-border);
  background: var(--danger-tint);
}

/* A shape as well as a colour: a dot for fine, a square for trouble. */
.outcome-shape {
  flex: none;
  width: 9px;
  height: 9px;
  margin-top: 0.5em;
  border-radius: 50%;
  background: var(--accent);
}

.review-outcome--failed .outcome-shape {
  border-radius: 1px;
  background: var(--danger);
}

.review-problems {
  margin: 0;
  overflow-wrap: anywhere;
  padding-left: 1.2em;
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.78rem;
  line-height: 1.6;
}

.review-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 10px;
}

/* Pinned to the dialog's bottom edge while the content above it scrolls. */
.review-actions--sticky {
  position: sticky;
  bottom: 0;
  z-index: 1;
  margin: 0 -24px -24px;
  padding: 14px 24px 24px;
  border-top: 1px solid var(--border);
  background: var(--bg-surface);
}

.review-actions--sticky .review-ack {
  flex: 1 1 100%;
  padding: 0;
}

.live-region {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

@media (max-width: 599px) {
  .review {
    padding: 18px;
  }

  .review-actions--sticky {
    margin: 0 -18px -18px;
    padding: 12px 18px max(18px, env(safe-area-inset-bottom, 0px));
  }

  /* Side by side while they fit, so the pinned footer stays short. */
  .review-actions .ui-btn {
    flex: 1 1 8rem;
  }
}
</style>
