<script setup lang="ts">
import { ref, watch } from 'vue'
import type { ServerInput } from '../../stores/server'
import ConnectionTest from '../common/ConnectionTest.vue'

const props = defineProps<{
  open: boolean
  initial?: ServerInput & { id?: string }
  submitLabel?: string
  /** Unique per form instance: the add form and an edit form can be open together. */
  idPrefix?: string
}>()

const emit = defineEmits<{
  submit: [data: ServerInput]
  cancel: []
}>()

const name = ref('')
const url = ref('')
const token = ref('')

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      name.value = props.initial?.name ?? ''
      url.value = props.initial?.url ?? ''
      token.value = props.initial?.token ?? ''
    }
  },
  { immediate: true }
)

function onSubmit() {
  emit('submit', { name: name.value, url: url.value, token: token.value })
}
</script>

<template>
  <form v-if="open" class="server-form" @submit.prevent="onSubmit">
    <div class="form-field">
      <label class="form-label">Name</label>
      <input v-model="name" type="text" placeholder="My Server" required />
    </div>
    <div class="form-field">
      <label class="form-label">Controller URL</label>
      <input v-model="url" type="text" placeholder="http://127.0.0.1:9090" required />
    </div>
    <div class="form-field">
      <label class="form-label">Secret</label>
      <input v-model="token" type="password" placeholder="secret from the clash_api_address entry" required />
    </div>
    <ConnectionTest :url="url" :secret="token" :id-prefix="idPrefix ?? `server-${initial?.id ?? 'new'}`" />
    <div class="form-actions">
      <button type="button" class="btn secondary" @click="emit('cancel')">Cancel</button>
      <button type="submit" class="btn primary">{{ submitLabel || 'Save' }}</button>
    </div>
  </form>
</template>

<style scoped>
.server-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  margin-top: 8px;
}

.form-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.form-label {
  font-size: 0.78rem;
  font-weight: 500;
  color: var(--text-secondary);
}

input {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 8px 12px;
  color: var(--text-primary);
  font-family: var(--font-display);
  font-size: 0.85rem;
  transition: border-color 0.2s;
}

input:focus {
  outline: none;
  border-color: var(--accent);
}

.form-actions {
  display: flex;
  gap: 10px;
  justify-content: flex-end;
  margin-top: 4px;
}

.btn {
  padding: 8px 16px;
  border-radius: var(--radius-sm);
  font-family: var(--font-display);
  font-size: 0.82rem;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s, border-color 0.2s;
  border: 1px solid var(--border);
  min-height: 40px;
}

.btn.secondary {
  background: var(--bg-surface);
  color: var(--text-secondary);
}

.btn.secondary:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.btn.primary {
  background: var(--accent-glow);
  border-color: var(--border-accent);
  color: var(--accent);
}

.btn.primary:hover {
  background: var(--accent-glow-strong);
  color: var(--text-primary);
}

@media (max-width: 768px), (pointer: coarse) {
  input,
  .btn {
    min-height: 44px;
  }
}
</style>
