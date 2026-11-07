<script setup lang="ts">
import { computed, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { LOCALES, type LocaleSetting } from '../../i18n/registry'
import { browserLocale } from '../../i18n'
import { useSettingsStore } from '../../stores/settings'
import DataCard from '../common/DataCard.vue'
import SettingsField from './SettingsField.vue'

const { t } = useI18n()
const settings = useSettingsStore()
const { theme, dateFormat, byteUnits, probeUrl, locale } = storeToRefs(settings)

// "Automatic (Русский)": the browser's pick, named in its own language.
const autoName = computed(() => LOCALES.find((l) => l.code === browserLocale.value)?.name ?? '')

const saved = ref<Record<string, number | null>>({
  locale: null,
  theme: null,
  dateFormat: null,
  byteUnits: null,
  probeUrl: null,
})

function save(key: 'locale' | 'theme' | 'dateFormat' | 'byteUnits', action: () => void) {
  action()
  saved.value[key] = Date.now()
}

const probeDraft = ref(probeUrl.value)
const probeError = ref<string | null>(null)
function saveProbeUrl() {
  if (probeDraft.value.trim() === probeUrl.value) return
  if (!settings.setProbeUrl(probeDraft.value)) {
    probeError.value = t('settings.appearance.probeUrl.invalid')
    return
  }
  probeError.value = null
  probeDraft.value = probeUrl.value
  saved.value.probeUrl = Date.now()
}
</script>

<template>
  <DataCard :title="t('settings.appearance.title')">
    <div class="appearance-fields">
      <SettingsField
        :label="t('settings.appearance.language.label')"
        :helper="t('settings.appearance.language.helper')"
        :saved-at="saved.locale"
        for="settings-locale"
      >
        <select
          id="settings-locale"
          :value="locale"
          @change="save('locale', () => settings.setLocale(($event.target as HTMLSelectElement).value as LocaleSetting))"
        >
          <option value="auto">{{ t('settings.appearance.language.auto', { name: autoName }) }}</option>
          <!-- Each language in its own name, with its own lang for screen readers. -->
          <option v-for="l in LOCALES" :key="l.code" :value="l.code" :lang="l.code">{{ l.name }}</option>
        </select>
      </SettingsField>

      <SettingsField
        :label="t('settings.appearance.theme.label')"
        :helper="t('settings.appearance.theme.helper')"
        :saved-at="saved.theme"
        for="settings-theme"
      >
        <select
          id="settings-theme"
          :value="theme"
          @change="save('theme', () => settings.setTheme(($event.target as HTMLSelectElement).value as any))"
        >
          <option value="auto">{{ t('settings.appearance.theme.auto') }}</option>
          <option value="dark">{{ t('settings.appearance.theme.dark') }}</option>
          <option value="light">{{ t('settings.appearance.theme.light') }}</option>
        </select>
      </SettingsField>

      <SettingsField
        :label="t('settings.appearance.dateFormat.label')"
        :helper="t('settings.appearance.dateFormat.helper')"
        :saved-at="saved.dateFormat"
        for="settings-date-format"
      >
        <select
          id="settings-date-format"
          :value="dateFormat"
          @change="save('dateFormat', () => settings.setDateFormat(($event.target as HTMLSelectElement).value as any))"
        >
          <option value="relative">{{ t('settings.appearance.dateFormat.relative') }}</option>
          <option value="iso">{{ t('settings.appearance.dateFormat.iso') }}</option>
          <option value="locale">{{ t('settings.appearance.dateFormat.locale') }}</option>
        </select>
      </SettingsField>

      <SettingsField
        :label="t('settings.appearance.byteUnits.label')"
        :helper="t('settings.appearance.byteUnits.helper')"
        :saved-at="saved.byteUnits"
        for="settings-byte-units"
      >
        <select
          id="settings-byte-units"
          :value="byteUnits"
          @change="save('byteUnits', () => settings.setByteUnits(($event.target as HTMLSelectElement).value as any))"
        >
          <option value="binary">{{ t('settings.appearance.byteUnits.binary') }}</option>
          <option value="decimal">{{ t('settings.appearance.byteUnits.decimal') }}</option>
        </select>
      </SettingsField>

      <SettingsField
        :label="t('settings.appearance.probeUrl.label')"
        for="probe-url"
        :helper="t('settings.appearance.probeUrl.helper')"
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
