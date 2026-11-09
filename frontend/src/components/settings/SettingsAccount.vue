<script setup lang="ts">
import { shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import DataCard from '../common/DataCard.vue'
import SettingsField from './SettingsField.vue'
import { useSessionStore } from '../../stores/session'
import { ApiRequestError } from '../../lib/api-error'
import { confirmSignedOut } from '../../lib/session-expiry'

const MIN_LENGTH = 12

const { t } = useI18n()
const session = useSessionStore()
const router = useRouter()

const current = shallowRef('')
const next = shallowRef('')
const confirm = shallowRef('')
const error = shallowRef<string | null>(null)
const success = shallowRef(false)
const busy = shallowRef(false)

/** The success line is about the last change: typing again clears it. */
function onEdit() {
  success.value = false
}

async function submit() {
  // The button is disabled while busy, but Enter in a field still submits the form.
  if (busy.value) return
  success.value = false
  error.value = null
  if (next.value.length < MIN_LENGTH) {
    error.value = t('settings.account.tooShort', { n: MIN_LENGTH }, MIN_LENGTH)
    return
  }
  if (next.value !== confirm.value) {
    error.value = t('settings.account.mismatch')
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
    error.value = e instanceof ApiRequestError ? e.message : t('settings.account.failed')
  } finally {
    busy.value = false
  }
}

async function signOut() {
  // logout() never rejects and clears this tab's session even when the hub doesn't answer.
  await session.logout()
  await router.push({ name: 'login' })
}
</script>

<template>
  <DataCard :title="t('settings.account.title')">
    <div class="account-fields">
      <div class="account-row">
        <span class="account-label">{{ t('settings.account.signedInAs') }}</span>
        <span class="account-value">{{ session.username }}</span>
      </div>

      <form class="password-form" @submit.prevent="submit" @input="onEdit">
        <SettingsField :label="t('settings.account.current')" for="account-current">
          <input
            v-model="current"
            id="account-current"
            data-test="current"
            type="password"
            autocomplete="current-password"
            required
          />
        </SettingsField>
        <SettingsField
          :label="t('settings.account.new')"
          for="account-new"
          :helper="t('settings.account.newHelper', { n: MIN_LENGTH }, MIN_LENGTH)"
        >
          <input v-model="next" id="account-new"
            data-test="new" type="password" autocomplete="new-password" required />
        </SettingsField>
        <SettingsField :label="t('settings.account.confirm')" for="account-confirm">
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
          {{ t('settings.account.changed') }}
        </p>
        <div class="form-actions">
          <button type="submit" class="ui-btn ui-btn--tinted" :disabled="busy">{{ t('settings.account.change') }}</button>
        </div>
      </form>

      <div class="signout-row">
        <button type="button" class="ui-btn" data-test="sign-out" @click="signOut">
          {{ t('settings.account.signOut') }}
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
</style>
