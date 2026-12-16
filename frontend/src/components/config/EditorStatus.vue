<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

export type CheckState = 'idle' | 'checking' | 'ok' | 'problems' | 'error'

// The YAML editor's own line: what the check says of its text, whether it's a draft, and the slot's Apply.
const props = defineProps<{
  check: CheckState
  problemCount: number
  /** The text differs from the live revision and is kept as a draft. */
  draft: boolean
}>()

const { t } = useI18n()

const checkText = computed(() => {
  switch (props.check) {
    case 'checking':
      return t('config.strip.checking')
    case 'ok':
      return t('config.strip.ok')
    case 'problems':
      return t('config.strip.problems', { n: props.problemCount }, props.problemCount)
    case 'error':
      return t('config.strip.checkError')
    default:
      return ''
  }
})
</script>

<template>
  <div class="editor-status">
    <div class="editor-status-badges">
      <span v-if="checkText" class="editor-status-check" :class="`editor-status-check--${check}`" role="status">
        <span class="editor-status-shape" aria-hidden="true" />{{ checkText }}
      </span>
      <span v-if="draft" class="editor-status-draft" data-test="draft-badge" :title="t('config.strip.draftHint')">
        {{ t('config.strip.draft') }}
      </span>
    </div>
    <div class="editor-status-actions">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.editor-status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin-bottom: 16px;
}

.editor-status-badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.editor-status-check,
.editor-status-draft {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-family: var(--font-mono);
  font-size: 0.7rem;
  font-weight: 500;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

/* The shape carries the state as well as the colour: a ring while checking,
   a dot when clean, a square for problems or a failed check. */
.editor-status-shape {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: 50%;
  background: currentColor;
}

.editor-status-check--checking .editor-status-shape {
  background: transparent;
  border: 1.5px solid currentColor;
}

.editor-status-check--problems,
.editor-status-check--error {
  border-color: var(--danger-border);
  color: var(--danger);
}

.editor-status-check--problems .editor-status-shape,
.editor-status-check--error .editor-status-shape {
  border-radius: 1px;
}

.editor-status-draft {
  border-style: dashed;
}

.editor-status-actions {
  margin-left: auto;
}
</style>
