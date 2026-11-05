<script setup lang="ts">
// "View YAML": the entry as it will be rendered, read-only. The panel sends entries with
// their keys in schema order (sortKeys) and the hub renders that order, so this shows it.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { entryToYaml } from '../../forms/entry-yaml'
import { sortKeys, type Schema } from '../../lib/schema-walk'

const props = defineProps<{ entry: Record<string, unknown>; root: Schema }>()
const { t } = useI18n()
const yaml = computed(() => entryToYaml(sortKeys(props.entry, { $ref: '#/$defs/serverEntry' }, props.root)).trimEnd())
</script>

<template>
  <details class="view-yaml" data-view-yaml>
    <summary class="view-yaml-summary">{{ t('forms.viewYaml') }}</summary>
    <pre class="view-yaml-body" tabindex="0" :aria-label="t('forms.viewYaml')">{{ yaml }}</pre>
  </details>
</template>

<style scoped>
.view-yaml {
  min-width: 0;
}

.view-yaml-summary {
  display: flex;
  align-items: center;
  min-height: 40px;
  font-size: 0.82rem;
  font-weight: 500;
  color: var(--text-secondary);
  cursor: pointer;
}

.view-yaml-summary:hover {
  color: var(--text-primary);
}

.view-yaml-summary:focus-visible,
.view-yaml-body:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}

/* Long values wrap rather than widen the page; indentation stays readable. */
.view-yaml-body {
  margin-top: 8px;
  padding: 12px;
  max-height: 24rem;
  overflow: auto;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 0.75rem;
  line-height: 1.55;
  color: var(--text-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

@media (max-width: 768px), (pointer: coarse) {
  .view-yaml-summary {
    min-height: 44px;
  }
}
</style>
