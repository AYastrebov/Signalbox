<script setup lang="ts">
// What a user used of their quota, and when it starts again: within a month, so without the year.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '../../stores/settings'
import type { Quota } from '../../types/hub'
import { formatBytes } from '../../utils/format'

const props = defineProps<{ quota: Quota }>()
const { t, locale } = useI18n()
const settings = useSettingsStore()

const share = computed(() => Math.min(1, props.quota.used / props.quota.bytes))
const text = computed(() => {
  const { used, bytes, resets_at } = props.quota
  const sizes = { used: formatBytes(used, settings.byteUnits), quota: formatBytes(bytes, settings.byteUnits) }
  if (resets_at === null) return t('users.quota.used', sizes)
  return t('users.quota.usedUntil', { ...sizes, day: new Date(resets_at * 1000).toLocaleDateString(locale.value, { month: 'short', day: 'numeric' }) })
})
</script>

<template>
  <p class="quota" :class="{ 'quota--up': share === 1 }" data-test="user-quota">
    <span class="quota-bar" aria-hidden="true"><span class="quota-fill" :style="{ width: `${share * 100}%` }" /></span>
    <span class="quota-text">{{ text }}</span>
  </p>
</template>

<style scoped>
.quota {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  margin: 0;
  font-size: 0.78rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
}

.quota-bar {
  flex: none;
  width: 96px;
  height: 6px;
  border-radius: 3px;
  background: var(--border);
  overflow: hidden;
}

.quota-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--text-secondary);
}

.quota--up .quota-fill {
  background: var(--danger);
}
</style>
