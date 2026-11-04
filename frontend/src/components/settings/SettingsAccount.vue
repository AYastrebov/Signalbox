<script setup lang="ts">
import { shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import DataCard from '../common/DataCard.vue'
import SettingsField from './SettingsField.vue'
import { useSessionStore } from '../../stores/session'
import { ApiRequestError } from '../../lib/api-error'
import { confirmSignedOut } from '../../lib/session-expiry'

const MIN_LENGTH = 12

const session = useSessionStore()
const router = useRouter()

const current = shallowRef('')
const next = shallowRef('')
const confirm = shallowRef('')
const error = shallowRef<string | null>(null)
const success = shallowRef(false)
const busy = shallowRef(false)

async function submit() {
  success.value = false
  error.value = null
  if (next.value.length < MIN_LENGTH) {
    error.value = `New password must be at least ${MIN_LENGTH} characters`
    return
  }
  if (next.value !== confirm.value) {
    error.value = "Passwords don't match"
    return
  }
  busy.value = true
  try {
    await session.changePassword(current.value, next.value)
    current.value = ''
    next.value = ''
    confirm.value = ''
    success.value = true
  } catch (e) {
    // A 401 is either a wrong current password or a session that ended
    // (expired, signed out elsewhere). Ask the sidecar which; when signed
    // out, confirmSignedOut() sends us to the login view with a way back.
    if (e instanceof ApiRequestError && e.status === 401 && (await confirmSignedOut())) return
    error.value = e instanceof ApiRequestError ? e.message : 'Could not change password'
  } finally {
    busy.value = false
  }
}

async function signOut() {
  try {
    await session.logout()
  } finally {
    router.push({ name: 'login' })
  }
}
</script>

<template>
  <DataCard title="Account">
    <div class="account-fields">
      <div class="account-row">
        <span class="account-label">Signed in as</span>
        <span class="account-value">{{ session.username }}</span>
      </div>

      <form class="password-form" @submit.prevent="submit">
        <SettingsField label="Current password" for="account-current">
          <input
            v-model="current"
            id="account-current"
            data-test="current"
            type="password"
            autocomplete="current-password"
            required
          />
        </SettingsField>
        <SettingsField label="New password" for="account-new" :helper="`At least ${MIN_LENGTH} characters`">
          <input v-model="next" id="account-new"
            data-test="new" type="password" autocomplete="new-password" required />
        </SettingsField>
        <SettingsField label="Confirm new password" for="account-confirm">
          <input
            v-model="confirm"
            id="account-confirm"
            data-test="confirm"
            type="password"
            autocomplete="new-password"
            required
          />
        </SettingsField>
        <p v-if="error" class="error-text" role="alert">{{ error }}</p>
        <p v-if="success" class="success-text" role="status">
          Password changed. Other sessions were signed out.
        </p>
        <div class="form-actions">
          <button type="submit" class="btn primary" :disabled="busy">Change password</button>
        </div>
      </form>

      <div class="signout-row">
        <button type="button" class="btn secondary" data-test="sign-out" @click="signOut">
          Sign out
        </button>
      </div>
    </div>
  </DataCard>
</template>

<style scoped>
.account-fields {
  display: flex;
  flex-direction: column;
  gap: 20px;
  max-width: 320px;
}

.account-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
}

.account-label {
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.account-value {
  font-family: var(--font-mono);
  font-size: 0.82rem;
  color: var(--text-primary);
  word-break: break-all;
}

.password-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.password-form input {
  width: 100%;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 10px 12px;
  min-height: 44px;
  color: var(--text-primary);
  font-family: var(--font-display);
  font-size: 0.85rem;
  transition: border-color 0.2s;
}

.password-form input:focus {
  outline: none;
  border-color: var(--accent);
}

.error-text {
  color: var(--danger);
  font-size: 0.78rem;
}

.success-text {
  color: var(--accent);
  font-size: 0.78rem;
}

.form-actions {
  display: flex;
  justify-content: flex-end;
}

.signout-row {
  padding-top: 14px;
  border-top: 1px solid var(--border);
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
  min-height: 44px;
}

.btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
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

.btn.primary:hover:not(:disabled) {
  background: var(--accent-glow-strong);
  color: var(--text-primary);
}
</style>
