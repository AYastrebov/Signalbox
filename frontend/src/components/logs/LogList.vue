<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { LogEntry } from '../../types/api'
import { useSettingsStore } from '../../stores/settings'
import { useMediaQuery } from '../../composables/useMediaQuery'
import VirtualList from '../common/VirtualList.vue'
import LogRow from './LogRow.vue'

const props = defineProps<{ entries: readonly LogEntry[]; wrap: boolean }>()

const { t } = useI18n()
const ROW = 28
const HEIGHT = 'max(320px, calc(100dvh - 17rem))'

const settings = useSettingsStore()
// Phone rows always wrap (time and level above the message), so their height
// varies and they render in normal flow; 1000 lines is the most there can be.
const phone = useMediaQuery('(max-width: 600px)')
const wrapped = computed(() => props.wrap || phone.value)

// VirtualList is generic, so InstanceType can't name it; it exposes its box.
const vlist = useTemplateRef<{ box: HTMLElement | null }>('vlist')
const flow = useTemplateRef<HTMLElement>('flow')
const boxFor = (isWrapped: boolean) => (isWrapped ? flow.value : (vlist.value?.box ?? null))
const scroller = () => boxFor(wrapped.value)

// Follow-tail: on while the view sits at the bottom. Scrolling up stops it,
// and the lines that arrive meanwhile are counted for the Jump button.
const following = shallowRef(true)
const seenSeq = shallowRef(0)
const unseen = computed(() => (following.value ? 0 : props.entries.filter((e) => e.seq > seenSeq.value).length))

function atEnd(el: HTMLElement) {
  return el.scrollHeight - el.scrollTop - el.clientHeight < ROW
}

function onScroll() {
  const el = scroller()
  if (!el) return
  const end = atEnd(el)
  if (end === following.value) return
  following.value = end
  if (!end) seenSeq.value = props.entries.at(-1)?.seq ?? 0
}

function scrollToEnd() {
  const el = scroller()
  if (el) el.scrollTop = el.scrollHeight
}

function jump() {
  following.value = true
  scrollToEnd()
}

watch(
  () => props.entries,
  async (next, prev) => {
    if (following.value) {
      await nextTick()
      scrollToEnd()
      return
    }
    // Reading back: once the buffer is full, every new line drops the oldest.
    // Shift by the dropped rows so the lines under the reader stay put.
    const el = scroller()
    const first = next[0]?.seq
    if (!el || wrapped.value || !prev?.length || first === undefined) return
    let dropped = 0
    while (dropped < prev.length && prev[dropped].seq < first) dropped++
    if (dropped) el.scrollTop = Math.max(0, el.scrollTop - dropped * ROW)
  },
  // Also on mount: the list remounts with a full buffer (say, when a search
  // stops matching nothing), and following has to start at the newest line.
  { immediate: true },
)

/** The first row at least partly in view, and how far the view is into it. */
function anchor(isWrapped: boolean): { seq: number; offset: number } | null {
  const el = boxFor(isWrapped)
  if (!el || !props.entries.length) return null
  if (!isWrapped) {
    const i = Math.min(props.entries.length - 1, Math.floor(el.scrollTop / ROW))
    return { seq: props.entries[i].seq, offset: el.scrollTop - i * ROW }
  }
  for (const row of el.children as HTMLCollectionOf<HTMLElement>) {
    if (row.offsetTop + row.offsetHeight > el.scrollTop) return { seq: Number(row.dataset.seq), offset: el.scrollTop - row.offsetTop }
  }
  return null
}

function restore(a: { seq: number; offset: number }) {
  const el = scroller()
  if (!el) return
  if (!wrapped.value) {
    const i = props.entries.findIndex((e) => e.seq >= a.seq)
    if (i >= 0) el.scrollTop = i * ROW + Math.min(a.offset, ROW - 1)
    return
  }
  const row = el.querySelector<HTMLElement>(`[data-seq="${a.seq}"]`)
  if (row) el.scrollTop = row.offsetTop + Math.min(a.offset, row.offsetHeight - 1)
}

// Toggling wrap (or crossing the phone breakpoint) swaps the scroll box. A
// follower stays at the end; a reader stays on the line they were reading.
// `flush: 'pre'` runs before the swap, while the old box can still be read.
watch(
  wrapped,
  async (_now, was) => {
    // `wrapped` already holds the new mode; the box on screen is still the old one.
    const a = following.value ? null : anchor(was)
    await nextTick()
    if (following.value) scrollToEnd()
    else if (a) restore(a)
  },
  { flush: 'pre' },
)

defineExpose({ following, jump })
</script>

<template>
  <div class="log-list">
    <VirtualList
      v-if="!wrapped"
      ref="vlist"
      :items="entries"
      :item-height="ROW"
      :item-key="(e: LogEntry) => String(e.seq)"
      :threshold="0"
      :height="HEIGHT"
      role="log"
      aria-live="off"
      :aria-label="t('logs.list.label')"
      class="scroll"
      @scroll.passive="onScroll"
    >
      <template #default="{ item }">
        <LogRow :entry="item" :wrap="false" :date-format="settings.dateFormat" :data-seq="item.seq" />
      </template>
    </VirtualList>
    <div
      v-else
      ref="flow"
      class="scroll flow"
      role="log"
      aria-live="off"
      :aria-label="t('logs.list.label')"
      :style="{ height: HEIGHT }"
      @scroll.passive="onScroll"
    >
      <LogRow v-for="e in entries" :key="e.seq" :entry="e" :wrap="true" :date-format="settings.dateFormat" :data-seq="e.seq" />
    </div>

    <button v-if="!following" type="button" class="jump" @click="jump">
      {{ unseen ? t('logs.list.jumpNew', { n: unseen }, unseen) : t('logs.list.jump') }}
    </button>
  </div>
</template>

<style scoped>
.log-list {
  position: relative;
}

.scroll {
  background: var(--bg-surface);
}

.flow {
  position: relative;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.jump {
  position: absolute;
  bottom: 14px;
  left: 50%;
  transform: translateX(-50%);
  min-height: 36px;
  padding: 6px 14px;
  border: 1px solid var(--border-accent);
  border-radius: 999px;
  background: var(--bg-elevated);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 0.75rem;
  white-space: nowrap;
  box-shadow: var(--shadow-card);
  cursor: pointer;
}

.jump:hover {
  background: var(--bg-hover);
}

.jump:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (max-width: 768px), (pointer: coarse) {
  .jump {
    min-height: 44px;
  }
}
</style>
