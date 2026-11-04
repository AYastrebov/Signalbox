<script setup lang="ts">
import BrandLockup from '../components/common/BrandLockup.vue'
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '../stores/auth'
import { useServerStore } from '../stores/server'
import ModeChooser from '../components/auth/ModeChooser.vue'
import PassphraseSetup from '../components/auth/PassphraseSetup.vue'
import ServerSetup from '../components/auth/ServerSetup.vue'
import type { Mode } from '../lib/vault'

const { t } = useI18n()
const router = useRouter()
const auth = useAuthStore()
const serverStore = useServerStore()

const step = ref<'mode' | 'passphrase' | 'server'>('mode')
const selectedMode = ref<Mode | undefined>(auth.mode)
const setupError = ref('')

async function onModeChosen(mode: Mode) {
  selectedMode.value = mode
  if (mode === 'none') {
    step.value = 'server'
    auth.initFromStorage() // ensure mode is set in store
    // Save empty vault with mode=none
    const { createEmptyVault, saveVault } = await import('../lib/vault')
    saveVault(createEmptyVault('none'))
  } else {
    step.value = 'passphrase'
  }
}

async function onPassphraseSet(passphrase: string) {
  setupError.value = ''
  try {
    await auth.setupPassphrase(passphrase)
    step.value = 'server'
  } catch (e) {
    setupError.value = (e as Error).message || t('auth.welcome.passphraseFailed')
  }
}

async function onServerAdded(server: { name: string; url: string; token: string }) {
  setupError.value = ''
  try {
    await serverStore.addServerAsync(server)
    router.push('/')
  } catch (e) {
    setupError.value = (e as Error).message || t('auth.welcome.serverFailed')
  }
}
</script>

<template>
  <div class="welcome-view">
    <div class="welcome-card">
      <BrandLockup class="card-lockup" />

      <div v-if="step === 'mode'" class="step">
        <div class="step-head">
          <h1 class="page-title">{{ t('auth.welcome.mode.title') }}</h1>
          <p class="page-subtitle">{{ t('auth.welcome.mode.subtitle') }}</p>
        </div>
        <ModeChooser :model-value="selectedMode" @update:model-value="onModeChosen" />
      </div>

      <div v-else-if="step === 'passphrase'" class="step">
        <div class="step-head">
          <h1 class="page-title">{{ t('auth.welcome.passphrase.title') }}</h1>
          <p class="page-subtitle">{{ t('auth.welcome.passphrase.subtitle') }}</p>
        </div>
        <PassphraseSetup @submit="onPassphraseSet" />
        <p v-if="setupError" class="setup-error">{{ setupError }}</p>
        <button class="back-link" @click="step = 'mode'">{{ t('auth.welcome.back') }}</button>
      </div>

      <div v-else-if="step === 'server'" class="step">
        <div class="step-head">
          <h1 class="page-title">{{ t('auth.welcome.server.title') }}</h1>
          <p class="page-subtitle">
            <i18n-t keypath="auth.welcome.server.subtitle" scope="global">
              <template #apiAddress><code>clash_api_address</code></template>
              <template #corsOrigins><code>cors_origins</code></template>
            </i18n-t>
          </p>
        </div>
        <ServerSetup @submit="onServerAdded" />
        <p v-if="setupError" class="setup-error">{{ setupError }}</p>
      </div>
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
  margin-bottom: 4px;
}

.step-head .page-subtitle {
  margin-top: 0;
  line-height: 1.5;
}

.welcome-view {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--bg-deep);
}

.welcome-card {
  width: 100%;
  max-width: 480px;
  background: var(--bg-primary);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 32px;
  box-shadow: var(--shadow-card);
}

.step {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.setup-error {
  font-size: 0.85rem;
  color: var(--danger);
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--danger-tint);
}

.back-link {
  align-self: flex-start;
  background: none;
  border: none;
  color: var(--accent);
  font-family: var(--font-display);
  font-size: 0.85rem;
  cursor: pointer;
  padding: 4px 0;
}

.back-link:hover {
  text-decoration: underline;
}
</style>
