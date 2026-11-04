<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue'
import type { LogEntry } from '../../types/api'
import { useSettingsStore } from '../../stores/settings'
import { useMediaQuery } from '../../composables/useMediaQuery'
import VirtualList from '../common/VirtualList.vue'
import LogRow from './LogRow.vue'

const props = defineProps<{ entries: readonly LogEntry[]; wrap: boolean }>()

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
const scroller = () => (wrapped.value ? flow.value : (vlist.value?.box ?? null))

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
)

// Toggling wrap swaps the scroll box; keep following if it was on.
watch(wrapped, async () => {
  if (!following.value) return
  await nextTick()
  scrollToEnd()
})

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
      aria-label="Log lines"
      class="scroll"
      @scroll.passive="onScroll"
    >
      <template #default="{ item }">
        <LogRow :entry="item" :wrap="false" :date-format="settings.dateFormat" />
      </template>
    </VirtualList>
    <div
      v-else
      ref="flow"
      class="scroll flow"
      role="log"
      aria-live="off"
      aria-label="Log lines"
      :style="{ height: HEIGHT }"
      @scroll.passive="onScroll"
    >
      <LogRow v-for="e in entries" :key="e.seq" :entry="e" :wrap="true" :date-format="settings.dateFormat" />
    </div>

    <button v-if="!following" type="button" class="jump" @click="jump">
      Jump to latest<template v-if="unseen"> ({{ unseen }} new)</template>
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
