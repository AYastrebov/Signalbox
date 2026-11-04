<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useAuthStore } from '../../stores/auth'
import { useSettingsStore } from '../../stores/settings'
import DataCard from '../common/DataCard.vue'
import SettingsField from './SettingsField.vue'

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

const timeoutOptions = [
  { label: '1 minute', value: 1 },
  { label: '5 minutes', value: 5 },
  { label: '10 minutes', value: 10 },
  { label: '15 minutes', value: 15 },
  { label: '30 minutes', value: 30 },
  { label: '1 hour', value: 60 },
]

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
    passphraseError.value = 'Passphrases do not match'
    return
  }
  if (newPassphrase.value.length < 6) {
    passphraseError.value = 'Passphrase must be at least 6 characters'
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
  <DataCard title="Authentication">
    <div class="auth-fields">
      <SettingsField
        label="Authentication mode"
        helper="Require a passphrase to open the panel"
        :saved-at="saved.mode"
      >
        <select
          :value="mode"
          @change="saveMode(($event.target as HTMLSelectElement).value as 'none' | 'passphrase')"
        >
          <option value="none">None</option>
          <option value="passphrase">Passphrase</option>
        </select>
        <p v-if="modeError" class="error-text">{{ modeError }}</p>
      </SettingsField>

      <template v-if="mode === 'passphrase'">
        <SettingsField
          label="Idle timeout"
          helper="Auto-lock after this many minutes of inactivity"
          :saved-at="saved.timeout"
        >
          <select
            :value="currentTimeout.value"
            @change="saveTimeout(Number(($event.target as HTMLSelectElement).value))"
          >
            <option v-for="opt in timeoutOptions" :key="opt.value" :value="opt.value">
              {{ opt.label }}
            </option>
          </select>
        </SettingsField>

        <div class="passphrase-section">
          <button
            v-if="!showPassphraseForm"
            class="btn secondary"
            @click="showPassphraseForm = true"
          >
            Change passphrase
          </button>

          <form v-else class="passphrase-form" @submit.prevent="submitPassphraseChange">
            <input
              v-model="currentPassphrase"
              type="password"
              placeholder="Current passphrase"
              autocomplete="current-password"
            />
            <input
              v-model="newPassphrase"
              type="password"
              placeholder="New passphrase"
              autocomplete="new-password"
            />
            <input
              v-model="confirmPassphrase"
              type="password"
              placeholder="Confirm new passphrase"
              autocomplete="new-password"
            />
            <p v-if="passphraseError" class="error-text">{{ passphraseError }}</p>
            <div class="form-actions">
              <button type="button" class="btn secondary" @click="showPassphraseForm = false">
                Cancel
              </button>
              <button type="submit" class="btn primary">Update passphrase</button>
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
  background: var(--bg-elevated);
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

.passphrase-form input:focus {
  outline: none;
  border-color: var(--accent);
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
  .passphrase-form input,
  .btn {
    min-height: 44px;
  }
}
</style>
