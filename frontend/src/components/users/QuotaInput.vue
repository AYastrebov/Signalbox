<script setup lang="ts">
// A number of GiB, or of GB where sizes are decimal.
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '../../stores/settings'

defineProps<{ id: string; describedby: string; required?: boolean }>()
const value = defineModel<string>({ required: true })
const { t } = useI18n()
const settings = useSettingsStore()
</script>

<template>
  <span class="quota-input">
    <!-- v-model would make the text of a number input a number. -->
    <input
      :id="id"
      :value="value"
      type="number"
      inputmode="decimal"
      min="0.001"
      max="8000000"
      step="any"
      :required="required"
      :aria-describedby="describedby"
      data-test="quota-size"
      @input="value = ($event.target as HTMLInputElement).value"
    />
    <span class="quota-unit">{{ t(settings.byteUnits === 'decimal' ? 'units.gb' : 'units.gib') }}</span>
  </span>
</template>

<style scoped>
.quota-input {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.quota-input input {
  width: 8rem;
  min-height: 44px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.9rem;
}

.quota-unit {
  font-family: var(--font-mono);
  font-size: 0.85rem;
  color: var(--text-secondary);
}

@media (max-width: 480px) {
  /* Smaller text zooms the page in iOS when the field gets focus. */
  .quota-input input {
    font-size: 16px;
  }
}
</style>
