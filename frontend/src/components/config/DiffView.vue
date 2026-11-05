<script setup lang="ts">
// A read-only unified diff. Like YamlEditor this pulls CodeMirror in, so it is
// only ever imported through defineAsyncComponent from ReviewDialog and lands
// in the lazy `codemirror` chunk.
import { onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { EditorView } from 'codemirror'
import { EditorState } from '@codemirror/state'
import { lineNumbers } from '@codemirror/view'
import { yaml } from '@codemirror/lang-yaml'
import { unifiedMergeView } from '@codemirror/merge'

const props = defineProps<{ base: string; next: string; label: string }>()
const emit = defineEmits<{ ready: [] }>()

const host = shallowRef<HTMLElement | null>(null)
let view: EditorView | null = null

// Added and removed lines carry a sign in the gutter as well as a tint, so the
// diff never depends on colour alone.
const theme = EditorView.theme({
  '&': {
    maxHeight: '22rem',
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
        EditorView.contentAttributes.of({ 'aria-label': props.label, tabindex: '0' }),
        unifiedMergeView({ original: props.base, mergeControls: false, highlightChanges: true, gutter: false }),
      ],
    }),
  })
  emit('ready')
}

onMounted(build)
watch(() => [props.base, props.next], build)
onBeforeUnmount(() => {
  view?.destroy()
  view = null
})
</script>

<template>
  <div ref="host" class="diff-view" />
</template>

<style scoped>
.diff-view {
  min-width: 0;
}
</style>
