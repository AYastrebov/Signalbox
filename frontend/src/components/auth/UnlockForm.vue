<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const props = defineProps<{
  error?: string
}>()

const emit = defineEmits<{
  (e: 'submit', passphrase: string): void
}>()

const passphrase = ref('')

function onSubmit() {
  emit('submit', passphrase.value)
}
</script>

<template>
  <form class="unlock-form" @submit.prevent="onSubmit">
    <div class="field">
      <label for="unlock-pass">{{ t('auth.unlock.label') }}</label>
      <input
        id="unlock-pass"
        v-model="passphrase"
        type="password"
        autocomplete="current-password"
        :placeholder="t('auth.unlock.placeholder')"
        autofocus
      />
    </div>

    <p v-if="props.error" class="form-error">{{ props.error }}</p>

    <button type="submit" class="ui-btn ui-btn--solid" :disabled="!passphrase">
      {{ t('auth.unlock.submit') }}
    </button>
  </form>
</template>

<style scoped>
.unlock-form {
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

.form-error {
  font-size: 0.85rem;
  color: var(--danger);
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--danger-tint);
}
</style>
