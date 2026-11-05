<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Problem, ProblemSource } from '../../types/hub'

const props = defineProps<{
  problems: Problem[]
  /** A check is running; the list may be about to change. */
  pending: boolean
}>()

const emit = defineEmits<{ jump: [line: number] }>()

const { t } = useI18n()

const atLines = computed(() =>
  props.problems
    .filter((p): p is Problem & { line: number } => p.line !== null)
    .sort((a, b) => a.line - b.line),
)
const wholeFile = computed(() => props.problems.filter((p) => p.line === null))

const sourceLabel = (source: ProblemSource) => t(`config.problems.source.${source}`)
</script>

<template>
  <div class="problems">
    <p class="problems-state" role="status">
      <template v-if="pending">{{ t('config.problems.checking') }}</template>
      <template v-else-if="!problems.length">{{ t('config.problems.none') }}</template>
    </p>

    <ul v-if="atLines.length" class="problems-list">
      <li v-for="(p, i) in atLines" :key="`${p.line}-${i}`">
        <button
          type="button"
          class="problem problem--jump"
          data-test="problem-line"
          :aria-label="t('config.problems.jump', { n: p.line, message: p.message })"
          @click="emit('jump', p.line)"
        >
          <span class="problem-head">
            <span class="problem-where">{{ t('config.problems.line', { n: p.line }) }}</span>
            <span class="problem-source">{{ sourceLabel(p.source) }}</span>
          </span>
          <span class="problem-message">{{ p.message }}</span>
        </button>
      </li>
    </ul>

    <section v-if="wholeFile.length" class="problems-group" data-test="problems-whole-file">
      <h3 class="problems-group-title">{{ t('config.problems.wholeFile') }}</h3>
      <ul class="problems-list">
        <li v-for="(p, i) in wholeFile" :key="i" class="problem">
          <span class="problem-head">
            <span class="problem-source">{{ sourceLabel(p.source) }}</span>
          </span>
          <span class="problem-message">{{ p.message }}</span>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.problems {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.problems-state {
  margin: 0;
  font-size: 0.85rem;
  color: var(--text-muted);
}

.problems-state:empty {
  display: none;
}

.problems-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.problem {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--danger-border);
  border-left-width: 3px;
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-primary);
  text-align: left;
  font: inherit;
}

.problem--jump {
  cursor: pointer;
  transition: background-color 0.2s, border-color 0.2s;
}

.problem--jump:hover {
  background: var(--bg-hover);
  border-color: var(--danger);
}

.problem--jump:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.problem-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.problem-where {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--danger);
  font-variant-numeric: tabular-nums;
}

.problem-source {
  padding: 1px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-family: var(--font-mono);
  font-size: 0.66rem;
  font-weight: 500;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.problem-message {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.problems-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.problems-group-title {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.7rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-muted);
}
</style>
