<script setup lang="ts">
import BrandLockup from '../components/common/BrandLockup.vue'
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '../stores/auth'
import UnlockForm from '../components/auth/UnlockForm.vue'

const { t } = useI18n()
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
    error.value = t('auth.unlock.incorrect')
  }
}
</script>

<template>
  <div class="unlock-view">
    <div class="unlock-card">
      <BrandLockup class="card-lockup" />
      <div class="step-head">
        <h1 class="page-title">{{ t('auth.unlock.title') }}</h1>
        <p class="page-subtitle">{{ t('auth.unlock.subtitle') }}</p>
      </div>

      <UnlockForm :error="error" @submit="onUnlock" />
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
</style>
