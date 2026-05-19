<script setup lang="ts">
import { shallowRef, onMounted } from 'vue'
import DataCard from '../common/DataCard.vue'
import { useApi } from '../../composables/useApi'
import type { VersionInfo } from '../../types/api'

const { fetchVersion } = useApi()
const serverVersion = shallowRef<VersionInfo | null>(null)

onMounted(async () => {
  try {
    serverVersion.value = await fetchVersion()
  } catch {
    // ignore — about card should still render build info
  }
})

const repoUrl = 'https://github.com/AYastrebov/docker-amneziawg-web-panel'

const buildDate = typeof __BUILD_DATE__ !== 'undefined' ? __BUILD_DATE__ : 'dev'
const version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev'
const sha = typeof __GIT_SHA__ !== 'undefined' ? __GIT_SHA__ : 'dev'
</script>

<template>
  <DataCard title="About">
    <div class="about-grid">
      <div class="about-row">
        <span class="about-label">Panel version</span>
        <span class="about-value">{{ version }}</span>
      </div>
      <div class="about-row">
        <span class="about-label">Commit</span>
        <a
          v-if="sha !== 'dev'"
          class="about-value link"
          :href="`${repoUrl}/commit/${sha}`"
          target="_blank"
          rel="noopener"
        >
          {{ sha }}
        </a>
        <span v-else class="about-value">{{ sha }}</span>
      </div>
      <div class="about-row">
        <span class="about-label">Build date</span>
        <span class="about-value">{{ buildDate === 'dev' ? buildDate : new Date(buildDate).toLocaleString() }}</span>
      </div>
      <div v-if="serverVersion" class="about-row">
        <span class="about-label">amneziawg-tools</span>
        <span class="about-value">{{ serverVersion.amneziawg_tools }}</span>
      </div>
      <div v-if="serverVersion" class="about-row">
        <span class="about-label">amneziawg-go</span>
        <span class="about-value">{{ serverVersion.amneziawg_go }}</span>
      </div>
      <div class="about-links">
        <a :href="repoUrl" target="_blank" rel="noopener">GitHub repository</a>
        <a :href="`${repoUrl}#api`" target="_blank" rel="noopener">API docs</a>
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
