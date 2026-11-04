<script setup lang="ts">
import { ref, computed } from 'vue'
import ConnectionTest from '../common/ConnectionTest.vue'

const emit = defineEmits<{
  (e: 'submit', server: { name: string; url: string; token: string }): void
}>()

const name = ref('')
const url = ref('')
const token = ref('')

const canSubmit = computed(() => {
  return name.value.trim().length > 0 && url.value.trim().length > 0 && token.value.trim().length > 0
})

function onSubmit() {
  emit('submit', {
    name: name.value.trim(),
    url: url.value.trim(),
    token: token.value.trim(),
  })
}
</script>

<template>
  <form class="server-setup" @submit.prevent="onSubmit">
    <div class="field">
      <label for="srv-name">Server name</label>
      <input id="srv-name" v-model="name" type="text" placeholder="e.g. Frankfurt edge" />
    </div>

    <div class="field">
      <label for="srv-url">Controller URL</label>
      <input id="srv-url" v-model="url" type="url" placeholder="http://127.0.0.1:9090" />
    </div>

    <div class="field">
      <label for="srv-token">Secret</label>
      <input id="srv-token" v-model="token" type="password" placeholder="secret from the clash_api_address entry" required />
    </div>

    <ConnectionTest :url="url" :secret="token" id-prefix="server-setup" />

    <button type="submit" class="submit-btn" :disabled="!canSubmit">
      Add server
    </button>
  </form>
</template>

<style scoped>

.server-setup {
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
