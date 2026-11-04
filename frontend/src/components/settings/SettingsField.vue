<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useNow } from '../../composables/useNow'

const props = defineProps<{
  label: string
  for?: string
  helper?: string
  savedAt?: number | null
}>()

const { t } = useI18n()
const now = useNow(1000)

const savedText = computed(() => {
  if (!props.savedAt) return ''
  const diffSec = Math.floor((now.value - props.savedAt) / 1000)
  if (diffSec < 1) return t('settings.field.savedNow')
  if (diffSec < 60) return t('settings.field.savedSeconds', { n: diffSec })
  return t('settings.field.savedMinutes', { n: Math.floor(diffSec / 60) })
})

const showSaved = computed(() => {
  if (!props.savedAt) return false
  return now.value - props.savedAt < 1500
})
</script>

<template>
  <div class="settings-field">
    <div class="field-header">
      <label class="field-label" :for="props.for">{{ label }}</label>
      <Transition name="fade">
        <span v-if="showSaved" class="saved-indicator">{{ savedText }}</span>
      </Transition>
    </div>
    <div class="field-control">
      <slot />
    </div>
    <p v-if="helper" class="field-helper">{{ helper }}</p>
  </div>
</template>

<style scoped>
.settings-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.field-label {
  font-size: 0.8rem;
  font-weight: 500;
  color: var(--text-secondary);
}

.saved-indicator {
  font-size: 0.72rem;
  color: var(--accent);
  font-weight: 500;
}

.field-control {
  display: flex;
  flex-direction: column;
}

.field-control :deep(select),
.field-control :deep(input[type="text"]),
.field-control :deep(input[type="password"]),
.field-control :deep(input[type="number"]) {
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 8px 12px;
  color: var(--text-primary);
  font-family: var(--font-display);
  font-size: 0.85rem;
  transition: border-color 0.2s;
  min-height: 40px;
}

.field-control :deep(select:focus),
.field-control :deep(input:focus) {
  outline: none;
  border-color: var(--accent);
}

.field-helper {
  font-size: 0.72rem;
  color: var(--text-muted);
  line-height: 1.4;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.25s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

/* Touch screens: full-size fields (The Thumb Rule). */
@media (max-width: 768px), (pointer: coarse) {
  .field-control :deep(select),
  .field-control :deep(input[type="text"]),
  .field-control :deep(input[type="url"]),
  .field-control :deep(input[type="password"]),
  .field-control :deep(input[type="number"]) {
    min-height: 44px;
  }
}
</style>
