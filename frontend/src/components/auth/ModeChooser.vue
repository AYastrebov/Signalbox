<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Mode } from '../../lib/vault'

defineProps<{
  modelValue: Mode | undefined
  disabled?: boolean
}>()

defineEmits<{
  (e: 'update:modelValue', value: Mode): void
}>()

const { t } = useI18n()

const options = computed<{ value: Mode; label: string; description: string }[]>(() => [
  {
    value: 'none',
    label: t('auth.modes.none.label'),
    description: t('auth.modes.none.description'),
  },
  {
    value: 'passphrase',
    label: t('auth.modes.passphrase.label'),
    description: t('auth.modes.passphrase.description'),
  },
])

const isSecure = typeof window !== 'undefined' && window.isSecureContext
</script>

<template>
  <div class="mode-chooser">
    <label
      v-for="opt in options"
      :key="opt.value"
      class="mode-option"
      :class="{ active: modelValue === opt.value, disabled: disabled || (opt.value === 'passphrase' && !isSecure) }"
    >
      <input
        type="radio"
        :value="opt.value"
        :checked="modelValue === opt.value"
        :disabled="disabled || (opt.value === 'passphrase' && !isSecure)"
        @change="$emit('update:modelValue', opt.value)"
      />
      <div class="option-body">
        <span class="option-label">{{ opt.label }}</span>
        <span class="option-desc">{{ opt.description }}</span>
        <span v-if="opt.value === 'passphrase' && !isSecure" class="option-warning">
          {{ t('auth.modes.insecure') }}
        </span>
      </div>
    </label>
  </div>
</template>

<style scoped>
.mode-chooser {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.mode-option {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 16px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s, border-color 0.2s;
}

.mode-option:hover:not(.disabled) {
  border-color: var(--border-accent);
  background: var(--bg-elevated);
}

.mode-option.active {
  border-color: var(--accent);
  background: var(--accent-glow);
}

.mode-option.disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.mode-option input {
  margin-top: 2px;
  accent-color: var(--accent);
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

.option-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.option-label {
  font-weight: 500;
  color: var(--text-primary);
  font-size: 0.95rem;
}

.option-desc {
  font-size: 0.8rem;
  color: var(--text-secondary);
  line-height: 1.4;
}

.option-warning {
  font-size: 0.78rem;
  color: var(--warning);
  margin-top: 2px;
}
</style>
