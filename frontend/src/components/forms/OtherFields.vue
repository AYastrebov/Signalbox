<script setup lang="ts">
// The keys a form doesn't render (from a newer shoes, or written in YAML), as a YAML block
// merged back on every valid edit (specs/27-protocol-forms.md, "Unknown fields kept"). A plain
// textarea, not CodeMirror, so the forms stay light. Until the text parses, the form keeps
// its last good value and the block reports the syntax error.
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { entryToYaml, mergeOther } from '../../forms/entry-yaml'
import type { Obj } from '../../forms/field-shape'
import { pathOf, useProblems } from './context'
import FieldShell from './FieldShell.vue'

const props = defineProps<{
  known: Obj
  other: Obj
  /** Every key the form renders at this level, set or not; typed here, they're ignored. */
  owned?: string[]
  segments: string[]
  /** Names the block for tests and styling: `root`, `protocol`, ... */
  name: string
}>()
const emit = defineEmits<{ update: [Obj] }>()
const { t, te } = useI18n()

const own = computed(() => pathOf([...props.segments, '(other)']))
// It shows the problems of its own keys, and its syntax error.
const problems = useProblems(() => [own.value, ...Object.keys(props.other).map((k) => pathOf([...props.segments, k]))], true)

const text = shallowRef('')
// Keys in the YAML that the form already edits: the form's value wins, and this says so.
const ignored = shallowRef<string[]>([])
const warning = computed(() => (ignored.value.length ? t('forms.other.ignored', { keys: ignored.value.join(', ') }, ignored.value.length) : undefined))
let shown = ''
const fingerprint = (o: Obj) => JSON.stringify(o)
// The text is never rewritten under the operator's cursor: a change from outside waits for blur.
const focused = shallowRef(false)
function sync() {
  const o = props.other
  if (fingerprint(o) === shown) return
  shown = fingerprint(o)
  text.value = Object.keys(o).length ? entryToYaml(o).trimEnd() : ''
}
watch(
  () => props.other,
  () => {
    if (!focused.value) sync()
  },
  { immediate: true },
)
function onBlur() {
  focused.value = false
  sync()
}

function onInput(next: string) {
  text.value = next
  const out = mergeOther(props.known, next, new Set(props.owned ?? []))
  if ('error' in out) {
    const key = out.error.startsWith('forms.') && te(out.error) ? out.error : null
    problems.report(key ? { messageKey: key, params: out.params } : { messageKey: 'forms.problem.yamlSyntax', params: { message: out.error } })
    return
  }
  problems.report(null)
  ignored.value = out.ignored ?? []
  const added: Obj = {}
  for (const [k, v] of Object.entries(out.entry)) if (!Object.hasOwn(props.known, k)) added[k] = v
  shown = fingerprint(added)
  emit('update', out.entry)
}
</script>

<template>
  <div class="other" :data-other="name">
    <FieldShell
      :path="own"
      :label="t('forms.other.label')"
      :help="t('forms.other.help')"
      :problems="problems.shown()"
      @touch="problems.touch()"
      :submitted="problems.submitted.value"
      :warning="warning"
    >
      <template #default="{ id, describedby, invalid }">
        <textarea
          :id="id"
          class="form-input"
          rows="4"
          :value="text"
          :placeholder="t('forms.other.placeholder')"
          :aria-describedby="describedby"
          :aria-invalid="invalid"
          autocapitalize="off"
          spellcheck="false"
          @focus="focused = true"
          @blur="onBlur"
          @input="onInput(($event.target as HTMLTextAreaElement).value)"
        />
      </template>
    </FieldShell>
  </div>
</template>
