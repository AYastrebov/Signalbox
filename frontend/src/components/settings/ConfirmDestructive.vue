<script setup lang="ts">
import { ref, watch, computed } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{
  open: boolean
  title: string
  description: string
  confirmText: string
}>()

const emit = defineEmits<{
  confirm: []
  cancel: []
}>()

const { t } = useI18n()
const input = ref('')
const dialogRef = ref<HTMLDialogElement | null>(null)

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      input.value = ''
      dialogRef.value?.showModal()
    } else {
      dialogRef.value?.close()
    }
  },
)

function onSubmit() {
  if (input.value === props.confirmText) {
    emit('confirm')
  }
}

function onClose() {
  emit('cancel')
}

const canConfirm = computed(() => input.value === props.confirmText)
</script>

<template>
  <dialog ref="dialogRef" class="confirm-dialog" @close="onClose">
    <form method="dialog" @submit.prevent="onSubmit">
      <h3 class="dialog-title">{{ title }}</h3>
      <p class="dialog-desc">{{ description }}</p>
      <div class="dialog-input-wrap">
        <label class="dialog-input-label">
          <i18n-t keypath="settings.confirm.prompt" scope="global">
            <template #text><strong>{{ confirmText }}</strong></template>
          </i18n-t>
        </label>
        <input
          v-model="input"
          type="text"
          class="dialog-input"
          :placeholder="confirmText"
          autocomplete="off"
          autocapitalize="off"
        />
      </div>
      <div class="dialog-actions">
        <button type="button" class="ui-btn" @click="onClose">{{ t('settings.confirm.cancel') }}</button>
        <button type="submit" class="ui-btn ui-btn--destructive" :disabled="!canConfirm">
          {{ title }}
        </button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.confirm-dialog {
  --btn-bg: var(--bg-elevated);
  /* The global margin reset removes the auto margin browsers centre a modal
     dialog with; restore it. */
  margin: auto;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 0;
  color: var(--text-primary);
  max-width: 420px;
  width: min(90vw, 420px);
  box-shadow: var(--shadow-card);
}

.confirm-dialog::backdrop {
  background: var(--scrim);
  backdrop-filter: blur(2px);
}

.confirm-dialog > form {
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.dialog-title {
  font-size: 1.1rem;
  font-weight: 600;
  color: var(--danger);
}

.dialog-desc {
  font-size: 0.85rem;
  color: var(--text-secondary);
  line-height: 1.5;
}

.dialog-input-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dialog-input-label {
  font-size: 0.78rem;
  color: var(--text-secondary);
}

.dialog-input-label strong {
  color: var(--text-primary);
  font-family: var(--font-mono);
}

.dialog-input {
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 10px 12px;
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.85rem;
  transition: border-color 0.2s;
}

.dialog-input:focus {
  outline: none;
  border-color: var(--accent);
}

.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 4px;
}
</style>
