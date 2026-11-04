<script setup lang="ts">
import { shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import DataCard from '../common/DataCard.vue'
import { useApi } from '../../composables/useApi'
import { useServerStore } from '../../stores/server'
import { getAppMode } from '../../lib/app-mode'
import { fetchHubStatus } from '../../lib/hub-api'
import type { VersionInfo } from '../../types/api'
import { formatDateTime } from '../../utils/format'

const { t } = useI18n()

const { fetchVersion } = useApi()
const serverStore = useServerStore()
const serverVersion = shallowRef<VersionInfo | null>(null)

// Refetch when the active server changes; Settings shows Servers and About
// side by side, so "Set active" must update this row.
watch(
  () => serverStore.activeServerId,
  async () => {
    serverVersion.value = null
    try {
      serverVersion.value = await fetchVersion()
    } catch {
      // ignore — about card should still render build info
    }
  },
  { immediate: true },
)

const adminVersion = shallowRef<string | null>(null)
if (getAppMode() === 'hub') {
  fetchHubStatus()
    .then((s) => { adminVersion.value = s.admin_version })
    .catch(() => {})
}

const repoUrl = 'https://github.com/AYastrebov/shoes-panel'
const shoesUrl = 'https://github.com/cfal/shoes'

const buildDate = typeof __BUILD_DATE__ !== 'undefined' ? __BUILD_DATE__ : 'dev'
const version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev'
const sha = typeof __GIT_SHA__ !== 'undefined' ? __GIT_SHA__ : 'dev'
</script>

<template>
  <DataCard :title="t('settings.about.title')">
    <div class="about-grid">
      <div class="about-row">
        <span class="about-label">{{ t('settings.about.panelVersion') }}</span>
        <span class="about-value">{{ version }}</span>
      </div>
      <div class="about-row">
        <span class="about-label">{{ t('settings.about.commit') }}</span>
        <a
          v-if="sha !== 'dev'"
          class="about-value link touch-target"
          :href="`${repoUrl}/commit/${sha}`"
          target="_blank"
          rel="noopener"
        >
          {{ sha }}
        </a>
        <span v-else class="about-value">{{ sha }}</span>
      </div>
      <div class="about-row">
        <span class="about-label">{{ t('settings.about.buildDate') }}</span>
        <span class="about-value">{{ buildDate === 'dev' ? buildDate : formatDateTime(new Date(buildDate)) }}</span>
      </div>
      <div v-if="adminVersion" class="about-row">
        <span class="about-label">{{ t('settings.about.sidecar') }}</span>
        <span class="about-value">shoes-admin {{ adminVersion }}</span>
      </div>
      <div v-if="serverVersion" class="about-row">
        <span class="about-label">{{ t('settings.about.shoesActive') }}</span>
        <span class="about-value">{{ serverVersion.version }}</span>
      </div>
      <div class="about-links">
        <a :href="repoUrl" class="touch-target" target="_blank" rel="noopener">{{ t('settings.about.repo') }}</a>
        <a :href="shoesUrl" class="touch-target" target="_blank" rel="noopener">shoes</a>
      </div>
    </div>
  </DataCard>
</template>

<style scoped>
.about-grid {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.about-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
}

.about-label {
  font-size: 0.8rem;
  color: var(--text-secondary);
  flex-shrink: 0;
}

.about-value {
  font-family: var(--font-mono);
  font-size: 0.82rem;
  color: var(--text-primary);
  text-align: right;
  min-width: 0;
  word-break: break-all;
}

.about-value.link {
  color: var(--accent);
  text-decoration: none;
}

.about-value.link:hover {
  text-decoration: underline;
}

.about-links {
  display: flex;
  gap: 16px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
  margin-top: 4px;
}

.about-links a {
  font-size: 0.82rem;
}
</style>
