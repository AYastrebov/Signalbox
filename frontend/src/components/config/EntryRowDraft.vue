<script setup lang="ts">
// An entries page's marker on a row with a draft in this browser (specs/27-protocol-forms.md,
// Stage 5): the operator's unsaved edit of that row outlives a reload, as a new entry's draft
// does with its banner. Resume opens the row's form on the draft; Discard drops it, and with it
// this marker, so focus goes to the row's Edit.
import { nextTick, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'

defineProps<{ label: string; busy: boolean }>()
const emit = defineEmits<{ resume: []; discard: [] }>()
const { t } = useI18n()
const root = useTemplateRef<HTMLElement>('root')

async function discard() {
  const row = root.value?.closest('li') ?? null
  emit('discard')
  await nextTick()
  row?.querySelector<HTMLElement>('[data-test="action-edit"]')?.focus()
}
</script>

<template>
  <div ref="root" class="row-draft" data-test="row-draft">
    <span class="row-draft-shape" aria-hidden="true" />
    <p class="row-draft-text">{{ t('config.entryDraft.found') }}</p>
    <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="busy" :aria-label="t('config.entryDraft.resumeLabel', { name: label })" data-test="row-draft-resume" @click="emit('resume')">
      {{ t('config.entryDraft.resume') }}
    </button>
    <button type="button" class="ui-btn ui-btn--small ui-btn--danger" :aria-label="t('config.entryDraft.discardLabel', { name: label })" data-test="row-draft-discard" @click="discard">
      {{ t('config.entryDraft.discard') }}
    </button>
  </div>
</template>

<style scoped>
.row-draft {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  min-width: 0;
}

/* The marker's shape: not colour alone. */
.row-draft-shape {
  width: 8px;
  height: 8px;
  border: 2px solid var(--accent);
  border-radius: 50%;
}

.row-draft-text {
  margin: 0;
  font-size: 0.8rem;
  color: var(--text-secondary);
}
</style>
