<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import BrandMark from './BrandMark.vue'

const { t } = useI18n()

// The product signature used on the auth screens: the same mark and wordmark
// as the sidebar header, so sign-in, unlock and onboarding read as the same
// product. It's a signature, not a heading: the screen's <h1> names the task.
</script>

<template>
  <div class="lockup">
    <span class="lockup-mark"><BrandMark /></span>
    <span class="lockup-text">
      <span class="lockup-name">signalbox</span>
      <span class="lockup-role">{{ t('common.brand.role') }}</span>
    </span>
  </div>
</template>

<style scoped>
.lockup {
  display: flex;
  align-items: center;
  gap: 12px;
}

.lockup-mark {
  flex-shrink: 0;
  width: 38px;
  height: 38px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--accent-glow);
  border-radius: 10px;
  border: 1px solid var(--border-accent);
}

.lockup-text {
  display: flex;
  flex-direction: column;
}

.lockup-name {
  font-family: var(--font-mono);
  font-weight: 600;
  font-size: 0.9rem;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}

.lockup-role {
  font-size: 0.7rem;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}
</style>
