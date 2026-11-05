<script setup lang="ts">
import { onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import DataCard from '../components/common/DataCard.vue'
import { useHubConfig } from '../composables/useHubConfig'

const { t } = useI18n()
const { view, loading, error, load } = useHubConfig()

onMounted(load)
</script>

<template>
  <div>
    <div class="page-header">
      <h1 class="page-title">{{ t('config.title') }}</h1>
    </div>

    <DataCard>
      <p v-if="error" class="state state-error" role="alert">{{ t('config.loadError', { message: error }) }}</p>
      <p v-else-if="loading && !view" class="state" role="status">{{ t('config.loading') }}</p>
      <p v-else-if="view" class="state">
        {{ t('config.liveRevision') }}:
        <span class="mono">{{ view.live ? `#${view.live.id}` : t('config.noRevision') }}</span>
      </p>
    </DataCard>
  </div>
</template>

<style scoped>
.state {
  margin: 0;
  padding: 16px 20px;
  color: var(--text-secondary);
}

.state-error {
  color: var(--danger);
}

.mono {
  font-family: var(--font-mono);
  color: var(--text-primary);
}
</style>
