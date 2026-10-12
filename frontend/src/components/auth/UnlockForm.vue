<script setup lang="ts">
import { ref } from 'vue'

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
      <label for="unlock-pass">Passphrase</label>
      <input
        id="unlock-pass"
        v-model="passphrase"
        type="password"
        autocomplete="current-password"
        placeholder="Enter your passphrase"
        autofocus
      />
    </div>

    <p v-if="props.error" class="form-error">{{ props.error }}</p>

    <button type="submit" class="submit-btn" :disabled="!passphrase">
      Unlock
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
  background: rgba(255, 71, 87, 0.1);
}

.submit-btn {
  padding: 10px 16px;
  border-radius: var(--radius-sm);
  border: none;
  background: var(--accent);
  color: var(--on-accent);
  font-family: var(--font-display);
  font-weight: 600;
  font-size: 0.9rem;
  cursor: pointer;
  transition: opacity 0.2s;
  min-height: 44px;
}

.submit-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.submit-btn:hover:not(:disabled) {
  opacity: 0.9;
}
</style>
