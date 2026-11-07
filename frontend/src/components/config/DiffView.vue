<script setup lang="ts">
// A read-only unified diff. Like YamlEditor this pulls CodeMirror in, so it is
// only ever imported through defineAsyncComponent from ReviewDialog and lands
// in the lazy `codemirror` chunk.
//
// It opens on the change: unchanged context folds to three lines around each hunk
// (`collapseUnchanged`), so the first change sits at the top of the box whatever the file's
// length, and the box is only as tall as the hunks. A fold needs no layout to work, unlike a
// scroll, and it keeps every hunk in view at once. A fold opens on a click; "Show all lines"
// opens them all, for the keyboard too.
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { EditorView } from 'codemirror'
import { EditorState, Text } from '@codemirror/state'
import { lineNumbers } from '@codemirror/view'
import { yaml } from '@codemirror/lang-yaml'
import { Chunk, unifiedMergeView } from '@codemirror/merge'

const props = defineProps<{
  base: string
  next: string
  label: string
  /** CodeMirror's "$ unchanged lines" phrase, `$` standing for the count. */
  unchangedLabel: string
  showAll: string
  foldAll: string
}>()
const emit = defineEmits<{ ready: [] }>()

const MARGIN = 3
const MIN_SIZE = 4

const host = shallowRef<HTMLElement | null>(null)
const expanded = shallowRef(false)
let view: EditorView | null = null

/** Whether folding hides anything, by collapseUnchanged's own arithmetic (@codemirror/merge). */
const folds = computed(() => {
  const a = Text.of(props.base.split('\n'))
  const b = Text.of(props.next.split('\n'))
  const chunks = Chunk.build(a, b)
  let prev = 1
  for (let i = 0; ; i++) {
    const chunk = i < chunks.length ? chunks[i] : null
    const from = i ? prev + MARGIN : 1
    const to = chunk ? b.lineAt(chunk.fromB).number - 1 - MARGIN : b.lines
    if (to - from + 1 >= MIN_SIZE) return true
    if (!chunk) break
    prev = b.lineAt(Math.min(b.length, chunk.toB)).number
  }
  return false
})

// Added and removed lines carry a sign in the gutter as well as a tint, so the
// diff never depends on colour alone.
const theme = EditorView.theme({
  '&': {
    // Short enough on a phone that the impact and Apply stay near.
    maxHeight: 'min(22rem, 45vh)',
    color: 'var(--text-primary)',
    backgroundColor: 'var(--bg-elevated)',
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius-sm)',
    fontSize: '0.78rem',
  },
  '&.cm-focused': { outline: '2px solid var(--accent)', outlineOffset: '2px' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.6', overflow: 'auto' },
  '.cm-content': { padding: '8px 0' },
  '.cm-gutters': {
    backgroundColor: 'var(--bg-elevated)',
    color: 'var(--text-muted)',
    borderRight: '1px solid var(--border)',
  },
  '.cm-lineNumbers .cm-gutterElement': { fontVariantNumeric: 'tabular-nums', padding: '0 8px 0 12px' },
  '.cm-changedLine': { backgroundColor: 'var(--accent-glow)', boxShadow: 'inset 3px 0 0 var(--accent)' },
  '.cm-changedLine::before': { content: '"+ "', color: 'var(--accent)', fontWeight: '700' },
  '.cm-deletedChunk': { backgroundColor: 'var(--danger-tint)', boxShadow: 'inset 3px 0 0 var(--danger)', paddingLeft: '6px' },
  '.cm-deletedChunk .cm-deletedLine': { backgroundColor: 'transparent', paddingLeft: '0' },
  '.cm-deletedChunk .cm-deletedLine::before': { content: '"− "', color: 'var(--danger)', fontWeight: '700' },
  '.cm-changedText': { backgroundColor: 'var(--accent-glow-strong)' },
  '.cm-collapsedLines': {
    color: 'var(--text-secondary)',
    background: 'var(--bg-surface)',
    borderBlock: '1px dashed var(--border)',
    fontFamily: 'var(--font-display)',
  },
})

function build() {
  view?.destroy()
  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: props.next,
      extensions: [
        theme,
        yaml(),
        lineNumbers(),
        EditorView.editable.of(false),
        EditorState.readOnly.of(true),
        EditorState.phrases.of({ '$ unchanged lines': props.unchangedLabel }),
        EditorView.contentAttributes.of({ 'aria-label': props.label, tabindex: '0' }),
        unifiedMergeView({
          original: props.base,
          mergeControls: false,
          highlightChanges: true,
          gutter: false,
          collapseUnchanged: expanded.value ? undefined : { margin: MARGIN, minSize: MIN_SIZE },
        }),
      ],
    }),
  })
  emit('ready')
}

onMounted(build)
watch(() => [props.base, props.next, expanded.value], build)
onBeforeUnmount(() => {
  view?.destroy()
  view = null
})
</script>

<template>
  <div class="diff-view">
    <div ref="host" class="diff-host" />
    <button
      v-if="folds"
      type="button"
      class="ui-btn ui-btn--small diff-fold"
      data-test="diff-fold"
      :aria-pressed="expanded"
      @click="expanded = !expanded"
    >
      {{ expanded ? foldAll : showAll }}
    </button>
  </div>
</template>

<style scoped>
.diff-view {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
}

.diff-host {
  align-self: stretch;
  min-width: 0;
}

/* The diff is a tab stop (its box scrolls), so its focus shows, over CodeMirror's dotted default. */
.diff-host :deep(.cm-editor.cm-focused) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (max-width: 768px), (pointer: coarse) {
  .diff-fold {
    min-height: 44px;
  }
}
</style>
