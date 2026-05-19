<script setup lang="ts">
import { ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '../../stores/settings'
import DataCard from '../common/DataCard.vue'
import SettingsField from './SettingsField.vue'

const settings = useSettingsStore()
const { theme, dateFormat, byteUnits } = storeToRefs(settings)

const saved = ref<Record<string, number | null>>({
  theme: null,
  dateFormat: null,
  byteUnits: null,
})

function save(key: 'theme' | 'dateFormat' | 'byteUnits', action: () => void) {
  action()
  saved.value[key] = Date.now()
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

select {
  width: 100%;
  cursor: pointer;
}
</style>
