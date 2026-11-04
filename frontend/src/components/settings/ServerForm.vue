<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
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

const { t } = useI18n()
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
      <label class="form-label">{{ t('settings.servers.form.name') }}</label>
      <input v-model="name" type="text" :placeholder="t('settings.servers.form.namePlaceholder')" required />
    </div>
    <div class="form-field">
      <label class="form-label">{{ t('settings.servers.form.url') }}</label>
      <input v-model="url" type="text" :placeholder="t('settings.servers.form.urlPlaceholder')" required />
    </div>
    <div class="form-field">
      <label class="form-label">{{ t('settings.servers.form.secret') }}</label>
      <input v-model="token" type="password" :placeholder="t('settings.servers.form.secretPlaceholder')" required />
    </div>
    <ConnectionTest :url="url" :secret="token" :id-prefix="idPrefix ?? `server-${initial?.id ?? 'new'}`" />
    <div class="form-actions">
      <button type="button" class="ui-btn" @click="emit('cancel')">{{ t('settings.servers.form.cancel') }}</button>
      <button type="submit" class="ui-btn ui-btn--tinted">{{ submitLabel || t('settings.servers.form.save') }}</button>
    </div>
  </form>
</template>

<style scoped>
.server-form {
  /* The form panel is already elevated; its buttons step back to surface. */
  --btn-bg: var(--bg-surface);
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

@media (max-width: 768px), (pointer: coarse) {
  input {
    min-height: 44px;
  }
}
</style>
