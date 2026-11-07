<script setup lang="ts">
// The only importer of CodeMirror: ConfigView loads this component with
// defineAsyncComponent, so everything here lands in the lazy `codemirror`
// chunk (vite.config.ts) and never in the main bundle.
import { onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { basicSetup, EditorView } from 'codemirror'
import { Compartment, EditorState, StateEffect } from '@codemirror/state'
import { hoverTooltip, tooltips, type ViewUpdate } from '@codemirror/view'
import { HighlightStyle, indentService, syntaxHighlighting } from '@codemirror/language'
import { linter, lintGutter, type Diagnostic } from '@codemirror/lint'
import { insertCompletionText, pickedCompletion, startCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete'
import { yaml, yamlLanguage } from '@codemirror/lang-yaml'
import { tags } from '@lezer/highlight'
import { handleRefresh, stateExtensions, updateSchema } from 'codemirror-json-schema'
import { yamlSchemaHover, yamlSchemaLinter } from 'codemirror-json-schema/yaml'
import { nameReferenceAt } from '../../lib/config-names'
import { schemaCompletionAt } from '../../lib/schema-completion'
import { problemDiagnostics } from './problem-diagnostics'
import type { Problem } from '../../types/hub'

/** The JSON Schema type the library takes, without depending on its typings package. */
type Schema = Parameters<typeof stateExtensions>[0]

const props = defineProps<{
  modelValue: string
  readonly: boolean
  problems: Problem[]
  schema: object | null
  names: string[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  ready: []
}>()

const { t } = useI18n()
const host = shallowRef<HTMLElement | null>(null)
let view: EditorView | null = null
const editable = new Compartment()

// The linters and the completions read these; the watchers below keep
// them current and ask CodeMirror to look again.
let problems: Problem[] = props.problems
let names: string[] = props.names
let schema: object | null = props.schema

/** Dispatched when new problems arrive, so the problems linter runs again. */
const problemsChanged = StateEffect.define<null>()
const problemsRefresh = (u: ViewUpdate) => u.transactions.some((tr) => tr.effects.some((e) => e.is(problemsChanged)))
// The lint configs share one delay (the largest); keep it short so problems
// show soon after a check answers.
const LINT_DELAY_MS = 400

// The schema is hints only (shoes check is authoritative), so its findings
// are warnings, kept apart from the problems the check reports.
const schemaLint = yamlSchemaLinter()
const schemaDiagnostics = (v: EditorView): Diagnostic[] =>
  schemaLint(v).map((d) => ({ ...d, severity: 'warning' }))

// Enough context to find the parent keys without reading the whole file.
const CONTEXT_LINES = 200

/** The lines around the cursor's, and the cursor's index among them. */
function linesAround(ctx: CompletionContext, below: number) {
  const line = ctx.state.doc.lineAt(ctx.pos)
  const first = Math.max(1, line.number - CONTEXT_LINES)
  const last = Math.min(ctx.state.doc.lines, line.number + below)
  const lines: string[] = []
  for (let n = first; n <= last; n++) lines.push(ctx.state.doc.line(n).text)
  return { lines, index: line.number - first, col: ctx.pos - line.from }
}

/** Inserts `text`, then opens the value suggestions (an applied completion doesn't count as typing). */
const applyThenSuggest =
  (text: string) => (v: EditorView, completion: Completion, from: number, to: number) => {
    v.dispatch({
      ...insertCompletionText(v.state, text, from, to),
      annotations: pickedCompletion.of(completion),
    })
    startCompletion(v)
  }

// Keys and values from the schema (codemirror-json-schema's own completion
// misses first keys and values behind a $ref: #66). Keys on an empty line
// wait for Ctrl+Space; values show as soon as `key: ` is typed.
function schemaCompletion(ctx: CompletionContext): CompletionResult | null {
  if (!schema) return null
  const { lines, index, col } = linesAround(ctx, CONTEXT_LINES)
  const found = schemaCompletionAt(lines, index, col, schema)
  if (!found?.options.length || (!found.typed && !found.value && !ctx.explicit)) return null
  return {
    from: ctx.pos - found.typed.length,
    options: found.options.map((o) => ({
      label: o.label,
      apply: o.opensValues ? applyThenSuggest(o.apply) : o.apply,
      type: o.kind === 'key' ? 'property' : 'enum',
      detail: o.detail,
      info: o.info,
      boost: o.boost,
    })),
    validFor: /^[\w.+-]*$/,
  }
}

function nameCompletion(ctx: CompletionContext): CompletionResult | null {
  if (!names.length) return null
  const { lines, index, col } = linesAround(ctx, 0)
  const ref = nameReferenceAt(lines, index, col)
  if (!ref) return null
  return {
    from: ctx.pos - ref.typed.length,
    options: names.map((label) => ({ label, type: 'variable', detail: t('config.editor.nameDetail') })),
    validFor: /^[\w.-]*$/,
  }
}

// lang-yaml keeps the indentation after a bare `key:`, so Enter left the next
// line beside the key instead of under it (and completion offered the outer
// mapping's keys there). Nest one unit deeper; anything else is lang-yaml's.
// (`undefined` hands over to lang-yaml; `null` would mean "no indentation".)
const nestAfterKey = indentService.of((cx, pos) => {
  const line = cx.lineAt(pos, -1)
  const before = line.text.slice(0, pos - line.from)
  if (!/^\s*(?:-\s+)*(?:[\w.-]+|"[^"]*"|'[^']*'):\s*(?:#.*)?$/.test(before)) return undefined
  return /^(\s*(?:-\s+)*)/.exec(before)![1].length + cx.unit
})

const editableState = (readonly: boolean) => [EditorState.readOnly.of(readonly), EditorView.editable.of(!readonly)]

// Colours come only from the theme tokens (main.css), so both themes follow
// the page without a second CodeMirror theme.
const theme = EditorView.theme({
  '&': {
    height: '100%',
    color: 'var(--text-primary)',
    backgroundColor: 'var(--bg-elevated)',
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius-sm)',
    fontSize: '0.8rem',
  },
  // The fields' focus ring (main.css), over CodeMirror's dotted default.
  '&.cm-focused': { outline: '2px solid var(--accent)', outlineOffset: '2px' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.6', overflow: 'auto' },
  '.cm-content': { caretColor: 'var(--accent)', padding: '8px 0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
    { backgroundColor: 'var(--accent-glow-strong)' },
  '.cm-activeLine': { backgroundColor: 'rgba(var(--texture-rgb), 0.05)' },
  '.cm-selectionMatch': { backgroundColor: 'var(--accent-glow)' },
  '.cm-gutters': {
    backgroundColor: 'var(--bg-elevated)',
    color: 'var(--text-muted)',
    borderRight: '1px solid var(--border)',
    borderTopLeftRadius: 'var(--radius-sm)',
    borderBottomLeftRadius: 'var(--radius-sm)',
  },
  '.cm-activeLineGutter': { backgroundColor: 'var(--bg-hover)', color: 'var(--text-secondary)' },
  '.cm-lineNumbers .cm-gutterElement': { fontVariantNumeric: 'tabular-nums', padding: '0 8px 0 12px' },
  '.cm-foldGutter .cm-gutterElement': { color: 'var(--text-muted)', padding: '0 4px' },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--bg-hover)',
    border: '1px solid var(--border)',
    color: 'var(--text-secondary)',
  },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--accent-glow)',
    outline: '1px solid var(--border-accent)',
  },
  '.cm-nonmatchingBracket, &.cm-focused .cm-nonmatchingBracket': { color: 'var(--danger)' },
  // Lint: the stock markers are SVGs with fixed colours. These carry the
  // severity as a shape too: a square for errors, a triangle for warnings.
  '.cm-lintRange-error': {
    backgroundImage: 'none',
    textDecoration: 'underline wavy var(--danger)',
    textUnderlineOffset: '3px',
  },
  '.cm-lintRange-warning': {
    backgroundImage: 'none',
    textDecoration: 'underline dashed var(--warning)',
    textUnderlineOffset: '3px',
  },
  '.cm-lintRange-info, .cm-lintRange-hint': {
    backgroundImage: 'none',
    textDecoration: 'underline dotted var(--text-muted)',
    textUnderlineOffset: '3px',
  },
  '.cm-gutter-lint': { width: '1.1em' },
  '.cm-gutter-lint .cm-gutterElement': { padding: '0', display: 'flex', alignItems: 'center', justifyContent: 'center' },
  '.cm-lint-marker': { content: 'none', width: '0.55em', height: '0.55em' },
  '.cm-lint-marker-error': { backgroundColor: 'var(--danger)', borderRadius: '1px' },
  '.cm-lint-marker-warning': { backgroundColor: 'var(--warning)', clipPath: 'polygon(50% 0, 100% 100%, 0 100%)' },
  '.cm-lint-marker-info': { backgroundColor: 'var(--text-muted)', borderRadius: '50%' },
  '.cm-tooltip': {
    backgroundColor: 'var(--bg-surface)',
    color: 'var(--text-primary)',
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius-sm)',
    boxShadow: 'var(--shadow-card)',
    fontFamily: 'var(--font-display)',
    fontSize: '0.8rem',
    maxWidth: 'min(28rem, 90vw)',
  },
  '.cm-tooltip-hover': { padding: '8px 10px', lineHeight: '1.5' },
  '.cm-tooltip-hover code': { fontFamily: 'var(--font-mono)', fontSize: '0.74rem' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--font-mono)', maxHeight: '14rem' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '4px 10px', lineHeight: '1.5' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: 'var(--accent-glow-strong)',
    color: 'var(--text-primary)',
  },
  '.cm-completionDetail': { color: 'var(--text-muted)', fontStyle: 'normal', marginLeft: '8px' },
  '.cm-completionMatchedText': { textDecoration: 'none', color: 'var(--accent)', fontWeight: '600' },
  '.cm-completionInfo': { padding: '8px 10px', fontFamily: 'var(--font-display)' },
  '.cm-diagnostic': { padding: '6px 10px', fontFamily: 'var(--font-mono)', fontSize: '0.76rem' },
  '.cm-diagnostic-error': { borderLeft: '3px solid var(--danger)' },
  '.cm-diagnostic-warning': { borderLeft: '3px dashed var(--warning)' },
  '.cm-diagnostic-info': { borderLeft: '3px dotted var(--text-muted)' },
  '.cm-diagnosticSource': { color: 'var(--text-muted)', opacity: '1' },
  '.cm-panels': { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panel input, .cm-panel button': { fontFamily: 'var(--font-display)', color: 'var(--text-primary)' },
  '.cm-textfield': {
    backgroundColor: 'var(--bg-elevated)',
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius-sm)',
  },
  '.cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--bg-elevated)',
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius-sm)',
  },
  '.cm-searchMatch': { backgroundColor: 'var(--accent-glow)', outline: '1px solid var(--border-accent)' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'var(--accent-glow-strong)' },
})

// Quiet, nearly monochrome highlighting: keys in the primary text colour,
// values a step back, comments muted. The accent stays for live state.
const highlight = HighlightStyle.define([
  { tag: [tags.definition(tags.propertyName), tags.propertyName], color: 'var(--text-primary)', fontWeight: '500' },
  { tag: [tags.string, tags.content, tags.special(tags.string)], color: 'var(--text-secondary)' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom, tags.keyword], color: 'var(--text-primary)' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'var(--text-muted)', fontStyle: 'italic' },
  { tag: [tags.labelName, tags.typeName, tags.meta, tags.processingInstruction], color: 'var(--warning)' },
  { tag: [tags.punctuation, tags.separator, tags.squareBracket, tags.brace], color: 'var(--text-muted)' },
  { tag: tags.invalid, color: 'var(--danger)' },
])

onMounted(() => {
  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: props.modelValue,
      extensions: [
        basicSetup,
        yaml(),
        nestAfterKey,
        theme,
        // The card clips its overflow; tooltips go on the body, with the theme.
        tooltips({ parent: document.body }),
        syntaxHighlighting(highlight),
        editable.of(editableState(props.readonly)),
        EditorView.contentAttributes.of({ 'aria-label': t('config.editor.label') }),
        stateExtensions((props.schema ?? undefined) as Schema),
        yamlLanguage.data.of({ autocomplete: schemaCompletion }),
        yamlLanguage.data.of({ autocomplete: nameCompletion }),
        hoverTooltip(yamlSchemaHover()),
        linter(schemaDiagnostics, { needsRefresh: handleRefresh, delay: LINT_DELAY_MS }),
        linter((v) => problemDiagnostics(problems, v.state.doc), { needsRefresh: problemsRefresh, delay: LINT_DELAY_MS }),
        lintGutter(),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) emit('update:modelValue', u.state.doc.toString())
        }),
      ],
    }),
  })
  emit('ready')
})

onBeforeUnmount(() => {
  view?.destroy()
  view = null
})

watch(
  () => props.modelValue,
  (text) => {
    if (!view || text === view.state.doc.toString()) return
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
  },
)

watch(
  () => props.readonly,
  (readonly) => view?.dispatch({ effects: editable.reconfigure(editableState(readonly)) }),
)

watch(
  () => props.schema,
  (next) => {
    schema = next
    if (view) updateSchema(view, (next ?? undefined) as Schema)
  },
)

watch(
  () => props.problems,
  (next) => {
    problems = next
    view?.dispatch({ effects: problemsChanged.of(null) })
  },
)

watch(
  () => props.names,
  (next) => {
    names = next
  },
)

/** Put the cursor at the start of a line, scroll it to the middle and focus the editor. */
function focusLine(line: number) {
  if (!view) return
  const doc = view.state.doc
  const target = doc.line(Math.min(Math.max(line, 1), doc.lines))
  view.dispatch({
    selection: { anchor: target.from },
    effects: EditorView.scrollIntoView(target.from, { y: 'center' }),
  })
  view.focus()
}

defineExpose({ focusLine })
</script>

<template>
  <div ref="host" class="yaml-editor" />
</template>

<style scoped>
.yaml-editor {
  height: 100%;
  min-height: 0;
}
</style>
