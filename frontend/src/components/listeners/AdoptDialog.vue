<script setup lang="ts">
// Adopt's review: the custom text's diff (what the hub cuts) plus what the hub does that the
// diff doesn't show (specs/27-protocol-forms.md, "Adopt and Edit as YAML"): the comment block
// above the item goes with it (for the first item, the comments at the top of the file too),
// comments inside it are dropped, it moves ahead of the custom entries, an unnamed
// listener's default controller name follows its new position, and a key under its old name
// (`global_limits`) is written under the current one (`global_settings`, spec 28).
import { useI18n } from 'vue-i18n'
import ReviewDialog from '../config/ReviewDialog.vue'
import type { ApplyResponse } from '../../composables/useHubConfig'
import type { ReviewPhase } from '../../composables/useReviewDialog'

defineProps<{
  open: boolean
  title: string
  base: string
  next: string
  phase: ReviewPhase
  outcome: ApplyResponse | null
  error: string | null
  errorKind: 'interrupted' | null
  /** The first custom item: the comments at the top of the text go with it. */
  first: boolean
  /** Adopt removes a comment with it (above it, at the top for the first, or inside); no note otherwise. */
  comments: boolean
  /** Set for an unnamed listener: its default name before and after. */
  rename: { before: string; after: string } | null
  /** Set when the hub writes a key under its current name: `global_limits` as `global_settings`. */
  renamedKey?: { before: string; after: string } | null
}>()
const emit = defineEmits<{ confirm: [message: string]; close: []; 'load-live': [] }>()
const { t } = useI18n()
</script>

<template>
  <ReviewDialog
    :open="open"
    file="panel"
    :title="title"
    :base="base"
    :next="next"
    :impact="null"
    mode="apply"
    :phase="phase"
    :outcome="outcome"
    :error="error"
    :error-kind="errorKind"
    @confirm="emit('confirm', $event)"
    @close="emit('close')"
    @load-live="emit('load-live')"
  >
    <template #notes>
      <ul class="adopt-notes" data-test="adopt-notes">
        <li v-if="comments" data-test="adopt-comments">{{ first ? `${t('listeners.adopt.comments')} ${t('listeners.adopt.commentsFirst')}` : t('listeners.adopt.comments') }}</li>
        <li>{{ t('listeners.adopt.moves') }}</li>
        <li v-if="rename" data-test="adopt-unnamed">
          <i18n-t v-if="rename.before === rename.after" keypath="listeners.adopt.unnamedSame" scope="global">
            <template #name><code>{{ rename.before }}</code></template>
          </i18n-t>
          <i18n-t v-else keypath="listeners.adopt.unnamed" scope="global">
            <template #before><code>{{ rename.before }}</code></template>
            <template #after><code>{{ rename.after }}</code></template>
          </i18n-t>
        </li>
        <li v-if="renamedKey" data-test="adopt-renamed-key">
          <i18n-t keypath="listeners.adopt.renamedKey" scope="global">
            <template #before><code>{{ renamedKey.before }}</code></template>
            <template #after><code>{{ renamedKey.after }}</code></template>
          </i18n-t>
        </li>
      </ul>
    </template>
  </ReviewDialog>
</template>

<style scoped>
.adopt-notes {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding-left: 1.1rem;
  font-size: 0.82rem;
  line-height: 1.5;
  color: var(--text-secondary);
}
</style>
