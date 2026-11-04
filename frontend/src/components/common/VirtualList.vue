<script setup lang="ts" generic="T">
import { computed, onMounted, onBeforeUnmount, shallowRef, useTemplateRef } from 'vue'

// Fixed-height windowed list. Below `threshold` items it renders everything
// in normal flow; past it, it becomes its own scroll box and renders only
// the rows in view (plus overscan), so 4000 rows cost about 40.
const props = withDefaults(
  defineProps<{
    items: readonly T[]
    itemHeight: number
    itemKey: (item: T) => string
    threshold?: number
    overscan?: number
    /** CSS height of the scroll box when virtualized. */
    height?: string
    role?: string
    /** ARIA role for each row wrapper, e.g. `listitem` under `role="list"`. */
    itemRole?: string
  }>(),
  { threshold: 200, overscan: 8, height: 'min(70vh, 720px)', role: undefined, itemRole: undefined },
)

const box = useTemplateRef<HTMLElement>('box')
const scrollTop = shallowRef(0)
const viewport = shallowRef(600)
let observer: ResizeObserver | null = null

const virtual = computed(() => props.items.length > props.threshold)
const total = computed(() => props.items.length * props.itemHeight)

const range = computed(() => {
  if (!virtual.value) return { start: 0, end: props.items.length }
  const first = Math.floor(scrollTop.value / props.itemHeight)
  const visible = Math.ceil(viewport.value / props.itemHeight)
  return {
    start: Math.max(0, first - props.overscan),
    end: Math.min(props.items.length, first + visible + props.overscan),
  }
})

const rows = computed(() => {
  const { start, end } = range.value
  const out: { item: T; index: number }[] = []
  for (let i = start; i < end; i++) out.push({ item: props.items[i], index: i })
  return out
})

function onScroll() {
  if (box.value) scrollTop.value = box.value.scrollTop
}

onMounted(() => {
  if (!box.value) return
  viewport.value = box.value.clientHeight || viewport.value
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => {
      if (box.value) viewport.value = box.value.clientHeight || viewport.value
    })
    observer.observe(box.value)
  }
})

onBeforeUnmount(() => observer?.disconnect())

// The scroll box, for parents that drive scrolling (LogList's follow-tail).
// A `scroll` listener on the component falls through to it as well.
defineExpose({ box })
</script>

<template>
  <div
    ref="box"
    class="vlist"
    :class="{ virtual }"
    :role="role"
    :style="virtual ? { height } : undefined"
    @scroll.passive="onScroll"
  >
    <div v-if="virtual" class="vlist-spacer" :style="{ height: `${total}px` }">
      <div
        v-for="row in rows"
        :key="itemKey(row.item)"
        class="vlist-row"
        :role="itemRole"
        :style="{ transform: `translateY(${row.index * itemHeight}px)`, height: `${itemHeight}px` }"
      >
        <slot :item="row.item" :index="row.index" />
      </div>
    </div>
    <template v-else>
      <div v-for="row in rows" :key="itemKey(row.item)" class="vlist-row-flow" :role="itemRole" :style="{ height: `${itemHeight}px` }">
        <slot :item="row.item" :index="row.index" />
      </div>
    </template>
  </div>
</template>

<style scoped>
.vlist.virtual {
  overflow-y: auto;
  overscroll-behavior: contain;
  position: relative;
}

.vlist-spacer {
  position: relative;
}

.vlist-row {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
}
</style>
