<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '../../stores/auth'
import { useSettingsStore } from '../../stores/settings'
import DataCard from '../common/DataCard.vue'
import SettingsField from './SettingsField.vue'

const { t } = useI18n()
const auth = useAuthStore()
const settings = useSettingsStore()
const { mode } = storeToRefs(auth)

const saved = ref<Record<string, number | null>>({
  mode: null,
  timeout: null,
  passphrase: null,
})

const showPassphraseForm = ref(false)
const currentPassphrase = ref('')
const newPassphrase = ref('')
const confirmPassphrase = ref('')
const passphraseError = ref<string | null>(null)
const modeError = ref<string | null>(null)

const timeoutOptions = [1, 5, 10, 15, 30, 60].map((value) => ({ value }))

function timeoutLabel(minutes: number) {
  return minutes % 60 === 0
    ? t('settings.auth.timeout.hours', { n: minutes / 60 }, minutes / 60)
    : t('settings.auth.timeout.minutes', { n: minutes }, minutes)
}

const currentTimeout = computed(() =>
  timeoutOptions.find((o) => o.value === settings.idleTimeoutMinutes) ?? timeoutOptions[3]
)

async function saveMode(next: 'none' | 'passphrase') {
  if (next === mode.value) return
  modeError.value = null
  if (next === 'passphrase') {
    showPassphraseForm.value = true
    return
  }
  try {
    await auth.changeMode(next)
    saved.value.mode = Date.now()
  } catch (e) {
    modeError.value = (e as Error).message
  }
}

function saveTimeout(minutes: number) {
  settings.setIdleTimeoutMinutes(minutes)
  auth.setIdleTimeoutMs(minutes * 60 * 1000)
  saved.value.timeout = Date.now()
}

async function submitPassphraseChange() {
  passphraseError.value = null
  if (newPassphrase.value !== confirmPassphrase.value) {
    passphraseError.value = t('settings.auth.mismatch')
    return
  }
  if (newPassphrase.value.length < 6) {
    passphraseError.value = t('settings.auth.tooShort', { n: 6 }, 6)
    return
  }
  try {
    await auth.changePassphrase(currentPassphrase.value, newPassphrase.value)
    showPassphraseForm.value = false
    currentPassphrase.value = ''
    newPassphrase.value = ''
    confirmPassphrase.value = ''
    saved.value.passphrase = Date.now()
  } catch (e) {
    passphraseError.value = (e as Error).message
  }
}

watch(showPassphraseForm, (isOpen) => {
  if (!isOpen) {
    currentPassphrase.value = ''
    newPassphrase.value = ''
    confirmPassphrase.value = ''
    passphraseError.value = null
  }
})
</script>

<template>
  <DataCard :title="t('settings.auth.title')">
    <div class="auth-fields">
      <SettingsField
        :label="t('settings.auth.mode.label')"
        :helper="t('settings.auth.mode.helper')"
        :saved-at="saved.mode"
        for="settings-auth-mode"
      >
        <select
          id="settings-auth-mode"
          :value="mode"
          @change="saveMode(($event.target as HTMLSelectElement).value as 'none' | 'passphrase')"
        >
          <option value="none">{{ t('settings.auth.mode.none') }}</option>
          <option value="passphrase">{{ t('settings.auth.mode.passphrase') }}</option>
        </select>
        <p v-if="modeError" class="error-text">{{ modeError }}</p>
      </SettingsField>

      <template v-if="mode === 'passphrase'">
        <SettingsField
          :label="t('settings.auth.timeout.label')"
          :helper="t('settings.auth.timeout.helper')"
          :saved-at="saved.timeout"
          for="settings-auth-timeout"
        >
          <select
            id="settings-auth-timeout"
            :value="currentTimeout.value"
            @change="saveTimeout(Number(($event.target as HTMLSelectElement).value))"
          >
            <option v-for="opt in timeoutOptions" :key="opt.value" :value="opt.value">
              {{ timeoutLabel(opt.value) }}
            </option>
          </select>
        </SettingsField>

        <div class="passphrase-section">
          <button
            v-if="!showPassphraseForm"
            class="ui-btn"
            @click="showPassphraseForm = true"
          >
            {{ t('settings.auth.change') }}
          </button>

          <form v-else class="passphrase-form" @submit.prevent="submitPassphraseChange">
            <input
              v-model="currentPassphrase"
              type="password"
              :placeholder="t('settings.auth.current')"
              autocomplete="current-password"
            />
            <input
              v-model="newPassphrase"
              type="password"
              :placeholder="t('settings.auth.new')"
              autocomplete="new-password"
            />
            <input
              v-model="confirmPassphrase"
              type="password"
              :placeholder="t('settings.auth.confirm')"
              autocomplete="new-password"
            />
            <p v-if="passphraseError" class="error-text">{{ passphraseError }}</p>
            <div class="form-actions">
              <button type="button" class="ui-btn" @click="showPassphraseForm = false">
                {{ t('settings.auth.cancel') }}
              </button>
              <button type="submit" class="ui-btn ui-btn--tinted">{{ t('settings.auth.update') }}</button>
            </div>
          </form>
        </div>
      </template>
    </div>
  </DataCard>
</template>

<style scoped>
.auth-fields {
  display: flex;
  flex-direction: column;
  gap: 20px;
  max-width: 320px;
}

select {
  width: 100%;
  cursor: pointer;
}

.passphrase-section {
  padding-top: 8px;
}

.passphrase-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.passphrase-form input {
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 10px 12px;
  color: var(--text-primary);
  font-family: var(--font-display);
  font-size: 0.85rem;
  transition: border-color 0.2s;
}

.error-text {
  color: var(--danger);
  font-size: 0.78rem;
}

.form-actions {
  display: flex;
  gap: 10px;
  justify-content: flex-end;
}

@media (max-width: 768px), (pointer: coarse) {
  select,
  .passphrase-form input {
    min-height: 44px;
  }
}
</style>
