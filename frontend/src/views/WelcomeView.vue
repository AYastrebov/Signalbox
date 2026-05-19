<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { useServerStore } from '../stores/server'
import ModeChooser from '../components/auth/ModeChooser.vue'
import PassphraseSetup from '../components/auth/PassphraseSetup.vue'
import ServerSetup from '../components/auth/ServerSetup.vue'
import type { Mode } from '../lib/vault'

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
    setupError.value = (e as Error).message || 'Failed to set passphrase'
  }
}

async function onServerAdded(server: { name: string; url: string; token: string }) {
  setupError.value = ''
  try {
    await serverStore.addServerAsync(server)
    router.push('/')
  } catch (e) {
    setupError.value = (e as Error).message || 'Failed to add server'
  }
}
</script>

<template>
  <div class="welcome-view">
    <div class="welcome-card">
      <div class="brand">
        <div class="logo-mark">
          <svg aria-hidden="true" width="32" height="32" viewBox="0 0 28 28" fill="none">
            <circle cx="14" cy="14" r="12" stroke="var(--accent)" stroke-width="1.5" opacity="0.4"/>
            <circle cx="14" cy="14" r="6" stroke="var(--accent)" stroke-width="1.5"/>
            <circle cx="14" cy="14" r="2" fill="var(--accent)"/>
            <line x1="14" y1="2" x2="14" y2="8" stroke="var(--accent)" stroke-width="1" opacity="0.5"/>
            <line x1="14" y1="20" x2="14" y2="26" stroke="var(--accent)" stroke-width="1" opacity="0.5"/>
            <line x1="2" y1="14" x2="8" y2="14" stroke="var(--accent)" stroke-width="1" opacity="0.5"/>
            <line x1="20" y1="14" x2="26" y2="14" stroke="var(--accent)" stroke-width="1" opacity="0.5"/>
          </svg>
        </div>
        <h1 class="welcome-title">AmneziaWG Panel</h1>
        <p class="welcome-subtitle">Secure your server credentials</p>
      </div>

      <div v-if="step === 'mode'" class="step">
        <h2 class="step-title">Choose authentication mode</h2>
        <ModeChooser :model-value="selectedMode" @update:model-value="onModeChosen" />
      </div>

      <div v-else-if="step === 'passphrase'" class="step">
        <h2 class="step-title">Create a passphrase</h2>
        <p class="step-desc">
          This passphrase encrypts all server tokens in your browser. It never leaves this device.
        </p>
        <PassphraseSetup @submit="onPassphraseSet" />
        <p v-if="setupError" class="setup-error">{{ setupError }}</p>
        <button class="back-link" @click="step = 'mode'">← Back</button>
      </div>

      <div v-else-if="step === 'server'" class="step">
        <h2 class="step-title">Add your first server</h2>
        <p class="step-desc">
          Enter the API URL and token from your docker-amneziawg container.
        </p>
        <ServerSetup @submit="onServerAdded" />
        <p v-if="setupError" class="setup-error">{{ setupError }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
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

.brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  margin-bottom: 28px;
}

.logo-mark {
  width: 48px;
  height: 48px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--accent-glow);
  border-radius: 12px;
  border: 1px solid var(--border-accent);
}

.welcome-title {
  font-size: 1.25rem;
  font-weight: 600;
  color: var(--text-primary);
}

.welcome-subtitle {
  font-size: 0.85rem;
  color: var(--text-secondary);
}

.step {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.step-title {
  font-size: 1.05rem;
  font-weight: 600;
  color: var(--text-primary);
}

.step-desc {
  font-size: 0.85rem;
  color: var(--text-secondary);
  line-height: 1.4;
}

.setup-error {
  font-size: 0.85rem;
  color: var(--danger);
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: rgba(255, 71, 87, 0.1);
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
