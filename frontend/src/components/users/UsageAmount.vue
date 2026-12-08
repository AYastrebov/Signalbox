<script setup lang="ts">
// Bytes a user moved, down and up.
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '../../stores/settings'
import type { Traffic } from '../../types/hub'
import { formatBytes } from '../../utils/format'

defineProps<{ traffic: Traffic }>()
const { t } = useI18n()
const settings = useSettingsStore()
</script>

<template>
  <span class="amount">
    <span class="down"><span aria-hidden="true">↓</span><span class="visually-hidden">{{ t('users.usage.download') }}</span> {{ formatBytes(traffic.download, settings.byteUnits) }}</span>
    {{ ' ' }}
    <span class="up"><span aria-hidden="true">↑</span><span class="visually-hidden">{{ t('users.usage.upload') }}</span> {{ formatBytes(traffic.upload, settings.byteUnits) }}</span>
  </span>
</template>

<style scoped>
.amount {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 2px 12px;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.down {
  color: var(--accent);
}

.up {
  color: var(--warning);
}
</style>
