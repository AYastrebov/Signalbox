<script setup lang="ts">
// One field's frame: a visible label tied to its control, the help text and the problems
// under it, both linked with aria-describedby. Problems show inline as the operator types;
// they're announced (role="alert") only after a submit.
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import type { FieldProblem } from '../../forms/rules'

const props = defineProps<{
  path: string
  label: string
  help?: string
  problems: FieldProblem[]
  submitted: boolean
  /** A non-blocking note, such as a port another listener uses. */
  warning?: string
  /** The control is several inputs: label it with a fieldset legend instead of a <label for>. */
  group?: boolean
  /** Offer "Not set" (removes the key). */
  clearable?: boolean
}>()
const emit = defineEmits<{ clear: []; touch: [] }>()

const { t } = useI18n()
const id = useId()
const helpId = `${id}-help`
const problemId = `${id}-problem`
const warningId = `${id}-warning`
const describedby = computed(
  () => [props.help ? helpId : '', props.problems.length ? problemId : '', props.warning ? warningId : ''].filter(Boolean).join(' ') || undefined,
)
const invalid = computed(() => props.problems.length > 0)
const message = (p: FieldProblem) => t(p.messageKey, p.params ?? {})
</script>

<template>
  <component
    :is="group ? 'fieldset' : 'div'"
    class="field"
    :class="{ 'field--invalid': invalid }"
    :data-field="path"
    @input="emit('touch')"
    @change="emit('touch')"
    @focusout="emit('touch')"
  >
    <legend v-if="group" class="field-label field-legend">{{ label }}</legend>
    <div v-if="!group || clearable" class="field-head">
      <label v-if="!group" class="field-label" :for="`${id}-control`">{{ label }}</label>
      <button
        v-if="clearable"
        type="button"
        class="ui-btn ui-btn--ghost ui-btn--small field-clear"
        :aria-label="t('forms.control.clearLabelled', { field: label })"
        data-clear
        @click="emit('clear')"
      >
        {{ t('forms.control.clear') }}
      </button>
    </div>
    <div class="field-control">
      <slot :id="`${id}-control`" :describedby="describedby" :invalid="invalid" />
    </div>
    <p v-if="help" :id="helpId" class="field-help">{{ help }}</p>
    <div v-if="problems.length" :id="problemId" class="field-problems">
      <p v-for="(p, i) in problems" :key="i" class="field-problem" :role="submitted ? 'alert' : undefined">{{ message(p) }}</p>
    </div>
    <p v-if="warning" :id="warningId" class="field-warning" data-warning>{{ warning }}</p>
  </component>
</template>

<style scoped>
.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 1.5rem;
}

.field-label {
  padding: 0;
  font-size: 0.8rem;
  font-weight: 500;
  color: var(--text-secondary);
}

.field-legend {
  margin-bottom: 0;
}

.field-clear {
  flex: none;
  margin-left: auto;
}

.field-control {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

/* Every control inside a field: Card Graphite on the card's raised step, mono for values. */
.field-control :deep(.form-input) {
  width: 100%;
  min-width: 0;
  min-height: 40px;
  padding: 8px 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.82rem;
  transition: border-color 0.2s;
}

.field-control :deep(textarea.form-input) {
  min-height: 6rem;
  resize: vertical;
  line-height: 1.5;
}

.field-control :deep(.form-input:focus) {
  outline: none;
  border-color: var(--accent);
}

.field-control :deep(.form-input:disabled),
.field-control :deep(.form-input[readonly]) {
  opacity: 0.5;
}

.field-control :deep(.form-input[aria-invalid='true']) {
  border-color: var(--danger-border);
}

.field-control :deep(.form-row) {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

/* Side by side while each keeps room; on a phone a long choice wraps to its own line
   rather than cutting its text short under the select's arrow. */
.field-control :deep(.form-row > .form-input) {
  flex: 1 1 10rem;
}

.field-control :deep(.form-row > select.form-input) {
  width: auto;
  flex-basis: auto;
}

.field-control :deep(.form-row > .ui-btn) {
  flex: none;
}

.field-help {
  font-size: 0.75rem;
  line-height: 1.45;
  color: var(--text-muted);
}

.field-problems {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.field-problem,
.field-warning {
  font-size: 0.78rem;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.field-problem {
  color: var(--danger);
}

.field-warning {
  color: var(--warning);
}

/* Touch screens: full-size controls (The Thumb Rule). */
@media (max-width: 768px), (pointer: coarse) {
  .field-control :deep(.form-input) {
    min-height: 44px;
  }
}
</style>
