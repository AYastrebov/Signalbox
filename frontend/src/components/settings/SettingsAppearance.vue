<script setup lang="ts">
import { ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '../../stores/settings'
import DataCard from '../common/DataCard.vue'
import SettingsField from './SettingsField.vue'

const settings = useSettingsStore()
const { theme, dateFormat, byteUnits, probeUrl } = storeToRefs(settings)

const saved = ref<Record<string, number | null>>({
  theme: null,
  dateFormat: null,
  byteUnits: null,
  probeUrl: null,
})

function save(key: 'theme' | 'dateFormat' | 'byteUnits', action: () => void) {
  action()
  saved.value[key] = Date.now()
}

const probeDraft = ref(probeUrl.value)
const probeError = ref<string | null>(null)
function saveProbeUrl() {
  if (probeDraft.value.trim() === probeUrl.value) return
  if (!settings.setProbeUrl(probeDraft.value)) {
    probeError.value = 'Enter an http:// or https:// URL.'
    return
  }
  probeError.value = null
  probeDraft.value = probeUrl.value
  saved.value.probeUrl = Date.now()
}
</script>

<template>
  <DataCard title="Appearance">
    <div class="appearance-fields">
      <SettingsField
        label="Theme"
        helper="Choose dark, light, or follow system"
        :saved-at="saved.theme"
      >
        <select
          :value="theme"
          @change="save('theme', () => settings.setTheme(($event.target as HTMLSelectElement).value as any))"
        >
          <option value="auto">Auto (system)</option>
          <option value="dark">Dark</option>
          <option value="light">Light</option>
        </select>
      </SettingsField>

      <SettingsField
        label="Date format"
        helper="How timestamps are shown across the panel"
        :saved-at="saved.dateFormat"
      >
        <select
          :value="dateFormat"
          @change="save('dateFormat', () => settings.setDateFormat(($event.target as HTMLSelectElement).value as any))"
        >
          <option value="relative">Relative (2m ago)</option>
          <option value="iso">ISO 8601</option>
          <option value="locale">Locale</option>
        </select>
      </SettingsField>

      <SettingsField
        label="Byte units"
        helper="Binary (1024) or decimal (1000) base for data counters"
        :saved-at="saved.byteUnits"
      >
        <select
          :value="byteUnits"
          @change="save('byteUnits', () => settings.setByteUnits(($event.target as HTMLSelectElement).value as any))"
        >
          <option value="binary">Binary (KiB, MiB…)</option>
          <option value="decimal">Decimal (KB, MB…)</option>
        </select>
      </SettingsField>

      <SettingsField
        label="Latency test URL"
        for="probe-url"
        helper="Fetched through each proxy by latency tests. URL-test groups use their own test URL. Clear it to restore the default."
        :saved-at="saved.probeUrl"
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
.appearance-fields {
  display: flex;
  flex-direction: column;
  gap: 20px;
  max-width: 320px;
}

/* Same look as the selects. */
.text-input {
  width: 100%;
  max-width: 420px;
  padding: 8px 12px;
  min-height: 40px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.8rem;
}

.text-input:focus {
  outline: none;
  border-color: var(--accent);
}

.field-error {
  margin: 6px 0 0;
  font-size: 0.78rem;
  color: var(--danger);
}

select {
  width: 100%;
  cursor: pointer;
}

@media (max-width: 768px), (pointer: coarse) {
  .text-input {
    min-height: 44px;
  }
}
</style>
