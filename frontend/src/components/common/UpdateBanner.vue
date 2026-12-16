<script setup lang="ts">
import { shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { getAppMode } from '../../lib/app-mode'
import { dismissReload, loadFailed, pendingReloadTarget, serverAnswers, updateOffered } from '../../lib/app-update'

// The shell's "a newer version is being served" note, and "part of the panel didn't load" when the
// server has no newer one (lib/app-update.ts). The live region
// stays in the DOM so screen readers announce the text when it appears; it never takes focus.
const { t } = useI18n()
const router = useRouter()
const hub = getAppMode() === 'hub'

function reload() {
  // A failed navigation reloads at the page it was opening; otherwise at the current URL.
  const target = pendingReloadTarget()
  if (target) window.location.assign(router.resolve(target).href)
  else window.location.reload()
}

const trying = shallowRef(false)
/** Try again found the server still away. */
const still = shallowRef(false)
watch(loadFailed, () => (still.value = false))

/** A reload while the server is down would lose the panel, so it asks first. */
async function tryAgain() {
  if (trying.value) return
  trying.value = true
  const answers = await serverAnswers()
  trying.value = false
  // Dismissed, or gone to another page, meanwhile.
  if (!loadFailed.value && !updateOffered.value) return
  if (answers) reload()
  else still.value = true
}
</script>

<template>
  <div class="update-banner-region" role="status" aria-live="polite">
    <div v-if="updateOffered" class="update-banner" data-test="update-banner">
      <p class="update-banner__text">{{ hub ? t('common.update.hub') : t('common.update.direct') }}</p>
      <div class="update-banner__actions">
        <button type="button" class="ui-btn ui-btn--small ui-btn--ghost" data-test="update-later" @click="dismissReload">
          {{ t('common.update.later') }}
        </button>
        <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" data-test="update-reload" @click="reload">
          {{ t('common.update.reload') }}
        </button>
      </div>
    </div>
    <div v-else-if="loadFailed" class="update-banner" data-test="load-failed">
      <p class="update-banner__text">{{ t(still ? 'common.loadFailed.still' : 'common.loadFailed.text') }}</p>
      <div class="update-banner__actions">
        <button type="button" class="ui-btn ui-btn--small ui-btn--ghost" data-test="load-dismiss" @click="dismissReload">
          {{ t('common.health.dismiss') }}
        </button>
        <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :aria-disabled="trying" data-test="load-retry" @click="tryAgain">
          {{ t(trying ? 'common.loadFailed.trying' : 'common.loadFailed.retry') }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.update-banner-region {
  position: fixed;
  right: max(24px, env(safe-area-inset-right, 0px));
  bottom: max(24px, env(safe-area-inset-bottom, 0px));
  z-index: 110;
  max-width: min(420px, calc(100vw - 32px));
  pointer-events: none;
}

.update-banner {
  --btn-bg: var(--bg-elevated);
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid var(--border-accent);
  border-radius: var(--radius);
  background: var(--bg-surface);
  box-shadow: var(--shadow-card);
  color: var(--text-primary);
  font-family: var(--font-display);
  pointer-events: auto;
}

.update-banner__text {
  margin: 0;
  font-size: 0.88rem;
  line-height: 1.45;
}

.update-banner__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 768px) {
  .update-banner-region {
    right: max(16px, env(safe-area-inset-right, 0px));
    left: max(16px, env(safe-area-inset-left, 0px));
    bottom: max(16px, env(safe-area-inset-bottom, 0px));
    max-width: none;
  }
}
</style>
