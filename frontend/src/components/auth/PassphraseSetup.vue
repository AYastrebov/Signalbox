<script setup lang="ts">
import { ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const emit = defineEmits<{
  (e: 'submit', passphrase: string): void
}>()

const passphrase = ref('')
const confirm = ref('')
const error = ref('')

const mismatch = computed(() => {
  return confirm.value.length > 0 && passphrase.value !== confirm.value
})

const tooShort = computed(() => {
  return passphrase.value.length > 0 && passphrase.value.length < 8
})

const canSubmit = computed(() => {
  return passphrase.value.length >= 8 && passphrase.value === confirm.value
})

function onSubmit() {
  error.value = ''
  if (!canSubmit.value) {
    error.value = mismatch.value ? t('auth.passphraseSetup.mismatch') : t('auth.passphraseSetup.tooShort')
    return
  }
  emit('submit', passphrase.value)
}
</script>

<template>
  <form class="passphrase-setup" @submit.prevent="onSubmit">
    <div class="field">
      <label for="pp-new">{{ t('auth.passphraseSetup.label') }}</label>
      <input
        id="pp-new"
        v-model="passphrase"
        type="password"
        autocomplete="new-password"
        :placeholder="t('auth.passphraseSetup.placeholder')"
        :class="{ error: tooShort }"
      />
      <span v-if="tooShort" class="hint error">{{ t('auth.passphraseSetup.tooShortHint') }}</span>
    </div>

    <div class="field">
      <label for="pp-confirm">{{ t('auth.passphraseSetup.confirmLabel') }}</label>
      <input
        id="pp-confirm"
        v-model="confirm"
        type="password"
        autocomplete="new-password"
        :placeholder="t('auth.passphraseSetup.confirmPlaceholder')"
        :class="{ error: mismatch }"
      />
      <span v-if="mismatch" class="hint error">{{ t('auth.passphraseSetup.mismatch') }}</span>
    </div>

    <p v-if="error" class="form-error">{{ error }}</p>

    <button type="submit" class="ui-btn ui-btn--solid" :disabled="!canSubmit">
      {{ t('auth.passphraseSetup.submit') }}
    </button>
  </form>
</template>

<style scoped>
.passphrase-setup {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field label {
  font-size: 0.82rem;
  font-weight: 500;
  color: var(--text-secondary);
}

.field input {
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: var(--font-display);
  font-size: 0.9rem;
  transition: border-color 0.2s;
}

.field input:focus {
  outline: none;
  border-color: var(--accent);
}

.field input.error {
  border-color: var(--danger);
}

.hint {
  font-size: 0.75rem;
  color: var(--text-muted);
}

.hint.error {
  color: var(--danger);
}

.form-error {
  font-size: 0.85rem;
  color: var(--danger);
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--danger-tint);
}
</style>
