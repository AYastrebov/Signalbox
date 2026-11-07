<script setup lang="ts">
// "View YAML": the entry as it will be rendered, read-only. The panel sends entries with
// their keys in schema order (sortKeys) and the hub renders that order, so this shows it.
// Secrets are hidden as in the review diff (forms/secrets.ts, one rule for both): passwords,
// keys, UUIDs and a PEM's text show as "[hidden N]" until Show secrets, which resets each time
// the block is closed.
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { ENTRY_DEFS, type EntryKind } from '../../forms/entry-kinds'
import { entryToYaml } from '../../forms/entry-yaml'
import { maskSecrets } from '../../forms/secrets'
import { sortKeys, type Schema } from '../../lib/schema-walk'

const props = defineProps<{ entry: Record<string, unknown>; root: Schema; kind?: EntryKind }>()
const { t } = useI18n()
const revealed = shallowRef(false)
const yaml = computed(() => entryToYaml(sortKeys(props.entry, { $ref: `#/$defs/${ENTRY_DEFS[props.kind ?? 'server']}` }, props.root)).trimEnd())
// The text as one entry: maskSecrets walks a list of entries, as the rendered file is.
const masked = computed(() => maskSecrets(yaml.value, yaml.value, (n) => t('config.review.secretToken', { n })))
const shown = computed(() => (revealed.value ? yaml.value : masked.value.base))

function onToggle(e: Event) {
  if (!(e.target as HTMLDetailsElement).open) revealed.value = false
}
</script>

<template>
  <details class="view-yaml" data-view-yaml @toggle="onToggle">
    <summary class="view-yaml-summary">{{ t('forms.viewYaml') }}</summary>
    <div v-if="masked.hidden" class="view-yaml-tools">
      <button type="button" class="ui-btn ui-btn--small" data-test="view-yaml-show-secrets" :aria-pressed="revealed" @click="revealed = !revealed">
        {{ t('config.review.showSecrets') }}
      </button>
    </div>
    <pre class="view-yaml-body" tabindex="0" :aria-label="t('forms.viewYaml')">{{ shown }}</pre>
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

.view-yaml-tools {
  display: flex;
  justify-content: flex-end;
  margin-top: 8px;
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
