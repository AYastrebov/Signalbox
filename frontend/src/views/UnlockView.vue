<script setup lang="ts">
import BrandMark from '../components/common/BrandMark.vue'
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import UnlockForm from '../components/auth/UnlockForm.vue'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

const error = ref('')

async function onUnlock(passphrase: string) {
  error.value = ''
  const ok = await auth.unlock(passphrase)
  if (ok) {
    const redirect = route.query.redirect as string | undefined
    router.push(redirect || '/')
  } else {
    error.value = 'Incorrect passphrase. Please try again.'
  }
}
</script>

<template>
  <div class="unlock-view">
    <div class="unlock-card">
      <div class="brand">
        <div class="logo-mark">
          <BrandMark :size="32" />
        </div>
        <h1 class="unlock-title">Panel locked</h1>
        <p class="unlock-subtitle">Enter your passphrase to continue</p>
      </div>

      <UnlockForm :error="error" @submit="onUnlock" />
    </div>
  </div>
</template>

<style scoped>
.unlock-view {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--bg-deep);
}

.unlock-card {
  width: 100%;
  max-width: 400px;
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

.unlock-title {
  font-size: 1.25rem;
  font-weight: 600;
  color: var(--text-primary);
}

.unlock-subtitle {
  font-size: 0.85rem;
  color: var(--text-secondary);
}
</style>
