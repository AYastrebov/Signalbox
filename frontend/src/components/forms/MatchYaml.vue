<script setup lang="ts">
// One rule value the form has no controls for, edited as YAML (specs/27-protocol-forms.md,
// "Stage 4", the rules form): a Match that uses `all`, `not` or a nested `any`, or a route whose
// chain holds an inline client. Nothing is written until the operator types, so the value
// comes back from a save of another field exactly as it was; while the text doesn't parse, the
// last value that did stays and the syntax error is a problem on this field.
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { EntryYamlError, entryToYaml, parseEntryYaml } from '../../forms/entry-yaml'
import { pathOf, useProblems } from './context'
import FieldShell from './FieldShell.vue'

const props = defineProps<{
  value: unknown
  /** The path to the value, ending with the key it sits under. */
  segments: string[]
  label: string
  help?: string
}>()
const emit = defineEmits<{ update: [unknown] }>()
const { t } = useI18n()

const path = computed(() => pathOf(props.segments))
// Everything under the value is this block's to show: nothing else renders inside it.
const problems = useProblems(() => path.value, true)

const text = shallowRef('')
let lastParsed: string | undefined
const fingerprint = (v: unknown) => JSON.stringify(v ?? null)
watch(
  () => props.value,
  (v) => {
    if (fingerprint(v) === lastParsed) return
    lastParsed = fingerprint(v)
    text.value = v === undefined ? '' : entryToYaml(v).trimEnd()
  },
  { immediate: true },
)

function onInput(next: string) {
  text.value = next
  if (next.trim() === '') {
    problems.report(null)
    lastParsed = fingerprint(undefined)
    emit('update', undefined)
    return
  }
  try {
    const value: unknown = parseEntryYaml(next)
    problems.report(null)
    lastParsed = fingerprint(value)
    emit('update', value)
  } catch (e) {
    if (e instanceof EntryYamlError) problems.report({ messageKey: e.messageKey, params: e.params })
    else problems.report({ messageKey: 'forms.problem.yamlSyntax', params: { message: e instanceof Error ? e.message : String(e) } })
  }
}
</script>

<template>
  <FieldShell :path="path" :label="label" :help="help" :problems="problems.shown()" :submitted="problems.submitted.value" @touch="problems.touch()">
    <template #default="{ id, describedby, invalid }">
      <textarea
        :id="id"
        class="form-input"
        data-yaml-block
        :value="text"
        rows="4"
        :aria-describedby="describedby"
        :aria-invalid="invalid"
        :placeholder="t('forms.other.placeholder')"
        autocapitalize="off"
        spellcheck="false"
        @input="onInput(($event.target as HTMLTextAreaElement).value)"
      />
    </template>
  </FieldShell>
</template>
