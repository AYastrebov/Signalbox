<script setup lang="ts">
// "More options": the disclosure every form uses for its less common fields, with the chevron
// the flex summary would otherwise lose. FieldGroup and the selection cache card both use it,
// so they look and behave the same.
import { useI18n } from 'vue-i18n'

const open = defineModel<boolean>('open', { default: false })
defineProps<{
  /** What the disclosure holds, when that says more than "More options". */
  label?: string
}>()
const { t } = useI18n()
</script>

<template>
  <details class="more" :open="open" @toggle="open = ($event.target as HTMLDetailsElement).open">
    <summary class="more-summary">{{ label ?? t('forms.more') }}</summary>
    <div class="more-body">
      <slot />
    </div>
  </details>
</template>

<style scoped>
.more {
  min-width: 0;
  border-top: 1px solid var(--border);
  padding-top: 4px;
}

.more-summary {
  display: flex;
  align-items: center;
  min-height: 40px;
  font-size: 0.82rem;
  font-weight: 500;
  color: var(--text-secondary);
  cursor: pointer;
}

/* The marker the flex summary lost: a chevron that turns down when open. */
.more-summary::before {
  content: '';
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  margin: 0 10px 0 2px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  transition: transform 0.2s;
}

.more[open] > .more-summary::before {
  transform: rotate(45deg);
}

@media (prefers-reduced-motion: reduce) {
  .more-summary::before {
    transition: none;
  }
}

.more-summary:hover {
  color: var(--text-primary);
}

.more-summary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}

.more-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  padding-top: 12px;
}

@media (max-width: 768px), (pointer: coarse) {
  .more-summary {
    min-height: 44px;
  }
}
</style>
