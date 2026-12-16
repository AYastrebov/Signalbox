<script setup lang="ts">
// What a hand edit of panel.shoes.yaml changed (`GET config/drift`), behind "Show what changed" in
// the drift banner: the file as the panel wrote it against the one on disk, read anew each time
// it's opened. The secrets stay hidden until Show secrets, as in a review (ReviewDialog).
import { computed, defineAsyncComponent, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { injectHubConfig } from '../../composables/config-context'
import type { DriftView } from '../../types/hub'

const { t } = useI18n()
const hub = injectHubConfig()

type MaskSecrets = typeof import('../../forms/secrets').maskSecrets
const mask = shallowRef<MaskSecrets | null>(null)
const files = shallowRef<DriftView | null>(null)
const error = shallowRef<string | null>(null)
const failed = shallowRef(false)
const open = shallowRef(false)
const ready = shallowRef(false)
const revealed = shallowRef(false)

const DiffView = defineAsyncComponent({
  loader: () => import('./DiffView.vue').then((m) => m.default),
  onError(_err, _retry, fail) {
    failed.value = true
    fail()
  },
})

const masked = computed(() =>
  files.value && mask.value ? mask.value(files.value.written, files.value.on_disk, (n) => t('config.review.secretToken', { n })) : null,
)
const shown = computed(() => (revealed.value && files.value ? { base: files.value.written, next: files.value.on_disk } : masked.value))

let asked = 0
async function onToggle(e: Event) {
  open.value = (e.target as HTMLDetailsElement).open
  const mine = ++asked
  files.value = null
  error.value = null
  ready.value = false
  revealed.value = false
  if (!open.value) return
  try {
    const [view, secrets] = await Promise.all([hub.drift(), import('../../forms/secrets')])
    // A chunk gone after an upgrade resolves to undefined (lib/app-update.ts): fail closed.
    if (!secrets?.maskSecrets) throw new Error(t('config.review.diffError'))
    if (mine !== asked) return
    mask.value = secrets.maskSecrets
    files.value = view
  } catch (err) {
    if (mine === asked) error.value = err instanceof Error ? err.message : String(err)
  }
}
</script>

<template>
  <details class="changes" data-test="drift-changes" @toggle="onToggle">
    <summary class="changes-summary" data-test="drift-show">{{ t('config.driftShow') }}</summary>
    <section v-if="open" class="changes-body" :aria-label="t('config.driftDiff')">
      <p v-if="error" class="changes-note changes-note--error" role="alert">{{ t('config.driftShowError', { message: error }) }}</p>
      <p v-else-if="failed" class="changes-note changes-note--error" role="alert">{{ t('config.review.diffError') }}</p>
      <template v-else>
        <template v-if="shown">
          <div class="changes-head">
            <h3 class="changes-title">{{ t('config.driftDiff') }}</h3>
            <button v-if="masked?.hidden" type="button" class="ui-btn ui-btn--small" :aria-pressed="revealed" data-test="drift-secrets" @click="revealed = !revealed">
              {{ t('config.review.showSecrets') }}
            </button>
          </div>
          <DiffView
            :base="shown.base"
            :next="shown.next"
            :label="t('config.driftDiff')"
            :unchanged-label="t('config.review.unchangedLines', { n: '$' })"
            :show-all="t('config.review.showAllLines')"
            :fold-all="t('config.review.foldLines')"
            @ready="ready = true"
          />
        </template>
        <p v-if="!ready" class="changes-note" role="status">{{ t('config.review.diffLoading') }}</p>
      </template>
    </section>
  </details>
</template>

<style scoped>
.changes {
  flex: 1 1 100%;
  min-width: 0;
}

.changes-summary {
  display: flex;
  align-items: center;
  width: fit-content;
  min-height: 44px;
  padding-right: 12px;
  color: var(--text-secondary);
  font-size: 0.85rem;
  font-weight: 500;
  cursor: pointer;
}

.changes-summary::-webkit-details-marker {
  display: none;
}

/* The marker a flex summary loses, as the review's "Show changes" has it. */
.changes-summary::before {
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

.changes[open] > .changes-summary::before {
  transform: rotate(45deg);
}

.changes-summary:hover {
  color: var(--text-primary);
}

.changes-summary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 4px;
}

.changes-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 12px;
  margin-bottom: 8px;
}

.changes-title {
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.82rem;
  font-weight: 500;
}

.changes-note {
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.85rem;
  line-height: 1.5;
}

.changes-note--error {
  color: var(--danger);
}

@media (max-width: 768px), (pointer: coarse) {
  .changes-head .ui-btn {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .changes-summary::before {
    transition: none;
  }
}
</style>
