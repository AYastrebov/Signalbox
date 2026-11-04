<script setup lang="ts">
import { ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import ConnectionTest from '../common/ConnectionTest.vue'

const emit = defineEmits<{
  (e: 'submit', server: { name: string; url: string; token: string }): void
}>()

const { t } = useI18n()
// An example address, not copy: the same in every locale.
const URL_EXAMPLE = 'http://127.0.0.1:9090'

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
      <label for="srv-name">{{ t('auth.serverSetup.name') }}</label>
      <input id="srv-name" v-model="name" type="text" :placeholder="t('auth.serverSetup.namePlaceholder')" />
    </div>

    <div class="field">
      <label for="srv-url">{{ t('auth.serverSetup.url') }}</label>
      <input id="srv-url" v-model="url" type="url" :placeholder="URL_EXAMPLE" />
    </div>

    <div class="field">
      <label for="srv-token">{{ t('auth.serverSetup.secret') }}</label>
      <input id="srv-token" v-model="token" type="password" :placeholder="t('auth.serverSetup.secretPlaceholder')" required />
    </div>

    <ConnectionTest :url="url" :secret="token" id-prefix="server-setup" />

    <button type="submit" class="ui-btn ui-btn--solid" :disabled="!canSubmit">
      {{ t('auth.serverSetup.submit') }}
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
</style>
