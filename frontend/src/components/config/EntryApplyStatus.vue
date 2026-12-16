<script setup lang="ts">
// An entries page's last apply (specs/27-protocol-forms.md, Stage 5, "An apply says it worked"):
// the revision and what shoes said, in the Config page's words, until the operator dismisses it
// or starts another change. It never takes focus: the text sits in a live region that stays in
// the page, so the change is heard, and the review's focus return is left as it is.
// A page may say more about an apply that worked (`message`, in place of the revision line) and
// offer what comes next in the default slot (spec 35: a new listener's link and QR code).
// A save with nothing to save ends here too (`unchanged`), in place of a review of nothing.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ApplyResponse } from '../../composables/useHubConfig'
import { FAILED_OUTCOMES, outcomeKey, outcomeText } from '../../lib/apply-outcome'

const props = defineProps<{ outcome: ApplyResponse | null; /** Said in place of the outcome's own sentence, for an apply that worked. */ message?: string | null; /** The entry that was saved as it was. */ unchanged?: string | null }>()
const emit = defineEmits<{ dismiss: [] }>()
const { t } = useI18n()

const failed = computed(() => !!props.outcome && FAILED_OUTCOMES.has(outcomeKey(props.outcome)))
const unconfirmed = computed(() => !!props.outcome && outcomeKey(props.outcome) === 'unconfirmed')
const text = computed(() => (!props.outcome ? (props.unchanged ? t('config.applyStatus.unchanged', { name: props.unchanged }) : '') : props.message && !failed.value && !unconfirmed.value ? props.message : outcomeText(props.outcome)))
</script>

<template>
  <div
    class="entry-apply-status"
    :class="{ 'entry-apply-status--shown': text, 'entry-apply-status--failed': failed, 'entry-apply-status--warn': unconfirmed }"
    data-test="apply-status"
  >
    <span v-if="text" class="status-shape" aria-hidden="true" />
    <p class="status-text" role="status" aria-live="polite" data-test="apply-status-text">{{ text }}</p>
    <div v-if="text && $slots.default" class="status-actions"><slot /></div>
    <button
      v-if="text"
      type="button"
      class="ui-btn ui-btn--small ui-btn--ghost"
      data-test="apply-status-dismiss"
      @click="emit('dismiss')"
    >
      {{ t('config.applyStatus.dismiss') }}
    </button>
  </div>
</template>

<style scoped>
/* Empty, it is only the live region: no box, no space. */
.entry-apply-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
}

.status-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

/* Out of the page's flow while empty, so the page's gaps don't stack around nothing; still in
   the tree, so the live region is there before its first message. */
.entry-apply-status:not(.entry-apply-status--shown) {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

.entry-apply-status--shown {
  margin-bottom: 16px;
  padding: 8px 8px 8px 14px;
  border: 1px solid var(--border-accent);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  --btn-bg: var(--bg-elevated);
}

.entry-apply-status--warn {
  border-color: var(--warning);
}

.entry-apply-status--failed {
  border-color: var(--danger-border);
  background: var(--danger-tint);
}

.status-text {
  flex: 1 1 14rem;
  min-width: 0;
  margin: 0;
  font-size: 0.88rem;
  line-height: 1.5;
  color: var(--text-primary);
  /* shoes' message can carry long absolute paths. */
  overflow-wrap: anywhere;
}

/* A shape as well as a colour: a dot for fine, a square for trouble. */
.status-shape {
  flex: none;
  align-self: flex-start;
  width: 9px;
  height: 9px;
  margin-top: 0.55em;
  border-radius: 50%;
  background: var(--accent);
}

.entry-apply-status--warn .status-shape {
  border-radius: 1px;
  background: var(--warning);
}

.entry-apply-status--failed .status-shape {
  border-radius: 1px;
  background: var(--danger);
}

.entry-apply-status .ui-btn {
  flex: none;
}

@media (max-width: 768px), (pointer: coarse) {
  .entry-apply-status .ui-btn {
    min-height: 44px;
    min-width: 44px;
  }
}

/* On a phone the offers take a row of their own, under the sentence and its Dismiss. */
@media (max-width: 600px) {
  .status-text {
    flex-basis: 10rem;
  }

  .status-actions {
    order: 1;
    flex-basis: 100%;
  }
}
</style>
