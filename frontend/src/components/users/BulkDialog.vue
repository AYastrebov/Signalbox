<script setup lang="ts">
// How many days, or how much quota, to add to the selected users.
import { shallowRef, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { useModal } from '../../composables/useModal'
import { useSettingsStore } from '../../stores/settings'
import type { BulkChange } from '../../types/hub'
import QuotaInput from './QuotaInput.vue'
import { fromQuotaInput } from './quota'

const props = defineProps<{
  what: 'days' | 'quota' | null
  /** How many users. */
  count: number
  /** Throws what the hub refuses. */
  save: (change: BulkChange) => Promise<void>
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const settings = useSettingsStore()

const dialog = shallowRef<HTMLDialogElement | null>(null)
const uid = useId()
const days = shallowRef('30')
const size = shallowRef('')
const saving = shallowRef(false)
const error = shallowRef<string | null>(null)

useModal(
  () => dialog.value,
  () => props.what !== null,
  {
    reset() {
      days.value = '30'
      size.value = ''
      error.value = null
    },
    opened: () => dialog.value?.querySelector('input')?.focus(),
  },
)

async function submit() {
  if (saving.value) return
  saving.value = true
  error.value = null
  try {
    await props.save(props.what === 'days' ? { action: 'add_days', days: Number(days.value) } : { action: 'add_quota', bytes: fromQuotaInput(size.value, settings.byteUnits) ?? 0 })
    emit('close')
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <dialog ref="dialog" class="bulk-dialog" :aria-labelledby="`${uid}-title`" @cancel.prevent="emit('close')" @close="what && emit('close')">
    <form v-if="what" class="bulk-form" @submit.prevent="submit">
      <h2 :id="`${uid}-title`" class="bulk-title">{{ t(`users.bulk.${what}Title`, { n: count }, count) }}</h2>
      <div class="bulk-field">
        <label class="bulk-label" :for="`${uid}-n`">{{ t(`users.bulk.${what}Field`) }}</label>
        <input v-if="what === 'days'" :id="`${uid}-n`" v-model="days" class="bulk-input" type="number" min="1" max="3650" step="1" required :aria-describedby="`${uid}-help`" data-test="bulk-n" />
        <QuotaInput v-else :id="`${uid}-n`" v-model="size" required :describedby="`${uid}-help`" />
        <small :id="`${uid}-help`" class="bulk-help">{{ t(`users.bulk.${what}Help`) }}</small>
      </div>
      <p v-if="error" class="bulk-error" role="alert" data-test="bulk-error">{{ error }}</p>
      <div class="bulk-actions">
        <button type="button" class="ui-btn" @click="emit('close')">{{ t('users.dialog.cancel') }}</button>
        <button type="submit" class="ui-btn ui-btn--tinted" :aria-disabled="saving" data-test="bulk-save">{{ t('users.bulk.add') }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.bulk-dialog {
  --btn-bg: var(--bg-elevated);
  margin: auto;
  width: min(92vw, 24rem);
  max-height: 90vh;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-card);
}

.bulk-dialog::backdrop {
  background: var(--scrim);
  backdrop-filter: blur(2px);
}

.bulk-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 24px;
}

.bulk-title {
  font-size: 1.05rem;
  font-weight: 600;
}

.bulk-field {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}

.bulk-label {
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.bulk-input {
  width: 8rem;
  min-height: 44px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.9rem;
}

.bulk-help {
  font-size: 0.76rem;
  line-height: 1.45;
  color: var(--text-muted);
}

.bulk-error {
  margin: 0;
  font-size: 0.82rem;
  color: var(--danger);
}

.bulk-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 480px) {
  .bulk-form {
    padding: 16px;
  }

  /* Smaller text zooms the page in iOS when the field gets focus. */
  .bulk-input {
    font-size: 16px;
  }
}
</style>
