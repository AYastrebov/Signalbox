<script setup lang="ts">
// What the Exits page's latency tests fetch, in this browser.
import { ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '../../stores/settings'
import DataCard from '../common/DataCard.vue'
import SettingsField from './SettingsField.vue'

const { t } = useI18n()
const settings = useSettingsStore()
const { probeUrl } = storeToRefs(settings)

const probeDraft = ref(probeUrl.value)
const savedAt = ref<number | null>(null)
const probeError = ref<string | null>(null)
function saveProbeUrl() {
  if (probeDraft.value.trim() === probeUrl.value) return
  if (!settings.setProbeUrl(probeDraft.value)) {
    probeError.value = t('settings.latency.invalid')
    return
  }
  probeError.value = null
  probeDraft.value = probeUrl.value
  savedAt.value = Date.now()
}
</script>

<template>
  <DataCard :title="t('settings.latency.title')">
    <div class="latency-fields">
      <SettingsField
        :label="t('settings.latency.label')"
        for="probe-url"
        :helper="t('settings.latency.helper')"
        :saved-at="savedAt"
      >
        <input
          id="probe-url"
          v-model="probeDraft"
          type="url"
          class="text-input"
          spellcheck="false"
          :aria-invalid="probeError ? 'true' : undefined"
          aria-describedby="probe-url-error"
          @change="saveProbeUrl"
          @keydown.enter.prevent="saveProbeUrl"
        />
        <p v-if="probeError" id="probe-url-error" class="field-error" role="alert">{{ probeError }}</p>
      </SettingsField>
    </div>
  </DataCard>
</template>

<style scoped>
.latency-fields {
  max-width: 420px;
}

.text-input {
  width: 100%;
  padding: 8px 12px;
  min-height: 40px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.8rem;
}

.field-error {
  margin: 6px 0 0;
  font-size: 0.78rem;
  color: var(--danger);
}

@media (max-width: 768px), (pointer: coarse) {
  .text-input {
    min-height: 44px;
  }
}
</style>
