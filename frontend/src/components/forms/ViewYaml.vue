<script setup lang="ts">
// "View YAML": the entry as it will be rendered, read-only. The panel sends entries with
// their keys in schema order (sortKeys) and the hub renders that order, so this shows it.
// A PEM's text stays folded here as in its field: it may hold a private key.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ENTRY_DEFS, type EntryKind } from '../../forms/entry-kinds'
import { entryToYaml } from '../../forms/entry-yaml'
import { withKey } from '../../forms/field-shape'
import { sortKeys, type Schema } from '../../lib/schema-walk'

const props = defineProps<{ entry: Record<string, unknown>; root: Schema; kind?: EntryKind }>()
const { t } = useI18n()
const shown = computed(() => (props.kind === 'pem' && typeof props.entry.data === 'string' && props.entry.data ? withKey(props.entry, 'data', t('forms.pem.yamlHidden')) : props.entry))
const yaml = computed(() => entryToYaml(sortKeys(shown.value, { $ref: `#/$defs/${ENTRY_DEFS[props.kind ?? 'server']}` }, props.root)).trimEnd())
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

/* The marker the flex summary lost: a chevron that turns down when open. */
.view-yaml-summary::before {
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

.view-yaml[open] > .view-yaml-summary::before {
  transform: rotate(45deg);
}

@media (prefers-reduced-motion: reduce) {
  .view-yaml-summary::before {
    transition: none;
  }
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
