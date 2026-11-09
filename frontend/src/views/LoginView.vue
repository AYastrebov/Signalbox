<script setup lang="ts">
import BrandLockup from '../components/common/BrandLockup.vue'
import { onMounted, ref, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useSessionStore } from '../stores/session'
import { safeRedirect } from '../lib/safe-redirect'
import { isUnreachableError } from '../lib/api-error'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const session = useSessionStore()

const username = ref('')
const password = ref('')
const error = shallowRef('')
const pending = shallowRef(false)
const usernameInput = ref<HTMLInputElement | null>(null)

const retrying = shallowRef(false)

onMounted(() => usernameInput.value?.focus())

async function onSubmit() {
  if (pending.value) return
  error.value = ''
  pending.value = true
  try {
    await session.login(username.value, password.value)
    await router.push(safeRedirect(route.query.redirect))
  } catch (e) {
    // No answer is not a wrong password: say which, and offer Try again.
    session.unreachable = isUnreachableError(e)
    if (!session.unreachable) error.value = (e as Error).message
  } finally {
    pending.value = false
  }
}

/** Ask the hub again. Signed in already (a cookie from before): go on; signed out: the form is ready. */
async function retry() {
  if (retrying.value) return
  retrying.value = true
  error.value = ''
  try {
    if (await session.refresh()) await router.push(safeRedirect(route.query.redirect))
  } catch {
    // Still no answer: the store keeps `unreachable`, so the message stays.
  } finally {
    retrying.value = false
  }
}
</script>

<template>
  <div class="login-view">
    <div class="login-card">
      <BrandLockup class="card-lockup" />
      <div class="step-head">
        <h1 class="page-title">{{ t('auth.login.title') }}</h1>
        <p class="page-subtitle">{{ t('auth.login.subtitle') }}</p>
      </div>

      <form class="login-form" @submit.prevent="onSubmit">
        <div v-if="session.unreachable" class="error-banner unreachable" role="alert" data-test="unreachable">
          <p class="unreachable-text">{{ t('auth.login.unreachable') }}</p>
          <button
            type="button"
            class="ui-btn ui-btn--small"
            data-test="retry"
            :disabled="retrying"
            @click="retry"
          >
            {{ retrying ? t('auth.login.retrying') : t('auth.login.retry') }}
          </button>
        </div>
        <div v-else-if="error" class="error-banner" role="alert">{{ error }}</div>

        <div class="field">
          <label for="login-user">{{ t('auth.login.username') }}</label>
          <input
            id="login-user"
            ref="usernameInput"
            v-model="username"
            type="text"
            name="username"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            required
          />
        </div>

        <div class="field">
          <label for="login-pass">{{ t('auth.login.password') }}</label>
          <input
            id="login-pass"
            v-model="password"
            type="password"
            name="password"
            autocomplete="current-password"
            required
          />
        </div>

        <button type="submit" class="ui-btn ui-btn--solid" :disabled="pending || !username || !password">
          {{ pending ? t('auth.login.pending') : t('auth.login.submit') }}
        </button>
      </form>
    </div>
  </div>
</template>

<style scoped>
/* Signature, then the task: the lockup is the product name, the <h1> names
   what this screen is for (global .page-title / .page-subtitle roles). */
.card-lockup {
  margin-bottom: 28px;
}

.step-head {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 24px;
}

.step-head .page-subtitle {
  margin-top: 0;
  line-height: 1.5;
}

.login-view {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--bg-deep);
}

.login-card {
  width: 100%;
  max-width: 400px;
  background: var(--bg-primary);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 32px;
  box-shadow: var(--shadow-card);
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.login-form .error-banner {
  margin-bottom: 0;
}

.unreachable {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.unreachable-text {
  margin: 0;
  line-height: 1.45;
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
  min-height: 44px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: var(--font-display);
  font-size: 0.9rem;
  transition: border-color 0.2s;
}

@media (max-width: 480px) {
  .login-card {
    padding: 24px 20px;
  }
}
</style>
