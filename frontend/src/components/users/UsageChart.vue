<script setup lang="ts">
// What a user moved over time: download as bars in the accent, upload as a dashed line in the
// warning colour, on one scale. Small, it is a picture next to its numbers; otherwise a slider that
// picks a point, by pointer or keys, for its owner to read out.
import { computed } from 'vue'
import type { Traffic } from '../../types/hub'

const props = defineProps<{
  points: Traffic[]
  small?: boolean
  /** The chosen point. */
  cursor?: number | null
  label?: string
  valuetext?: string
  describedby?: string
}>()
const emit = defineEmits<{ choose: [number | null] }>()

const W = 600
const H = 120
const step = computed(() => W / Math.max(1, props.points.length))
const peak = computed(() => Math.max(1, ...props.points.flatMap((p) => [p.upload, p.download])))
const height = (v: number) => (v === 0 ? 0 : Math.max(2, (v / peak.value) * (H - 4)))

const bars = computed(() =>
  props.points.flatMap((p, i) => {
    const h = height(p.download)
    return h ? [{ i, x: (i + 0.14) * step.value, y: H - h, h, width: step.value * 0.72 }] : []
  }),
)
const line = computed(() =>
  props.points.some((p) => p.upload) ? props.points.map((p, i) => `${i ? 'L' : 'M'}${((i + 0.5) * step.value).toFixed(1)} ${(H - height(p.upload)).toFixed(1)}`).join('') : '',
)

function onMove(e: PointerEvent) {
  const box = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
  if (box.width <= 0) return
  const i = Math.floor(((e.clientX - box.left) / box.width) * props.points.length)
  emit('choose', Math.min(Math.max(i, 0), props.points.length - 1))
}

function onKey(e: KeyboardEvent) {
  const last = props.points.length - 1
  const at = props.cursor ?? null
  let next: number | null
  if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = at === null ? last : Math.max(0, at - 1)
  else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = at === null ? last : Math.min(last, at + 1)
  else if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = last
  else if (e.key === 'Escape' && at !== null) next = null
  else return
  e.preventDefault()
  // Escape would also close the dialog the chart is in.
  e.stopPropagation()
  emit('choose', next)
}

const slider = computed(() =>
  props.small
    ? { 'aria-hidden': true }
    : {
        role: 'slider',
        tabindex: 0,
        'aria-label': props.label,
        'aria-describedby': props.describedby,
        'aria-valuemin': 0,
        'aria-valuemax': props.points.length - 1,
        'aria-valuenow': props.cursor ?? props.points.length - 1,
        'aria-valuetext': props.valuetext,
        onPointermove: onMove,
        onPointerdown: onMove,
        onPointerleave: () => emit('choose', null),
        onBlur: () => emit('choose', null),
        onKeydown: onKey,
      },
)
</script>

<template>
  <svg class="usage-chart" :class="{ 'usage-chart--small': small }" :viewBox="`0 0 ${W} ${H}`" preserveAspectRatio="none" v-bind="slider">
    <template v-if="!small">
      <line v-for="n in 3" :key="n" class="grid" x1="0" :x2="W" :y1="(H / 4) * n" :y2="(H / 4) * n" />
    </template>
    <line class="grid" x1="0" :x2="W" :y1="H" :y2="H" />
    <rect v-if="cursor != null" class="chosen" :x="cursor * step" y="0" :width="step" :height="H" />
    <rect v-for="b in bars" :key="b.i" class="bar" :x="b.x" :y="b.y" :width="b.width" :height="b.h" />
    <template v-if="line">
      <path v-if="!small" class="up up--edge" :d="line" />
      <path class="up" :d="line" />
    </template>
  </svg>
</template>

<style scoped>
.usage-chart {
  display: block;
  width: 100%;
  height: 140px;
  touch-action: pan-y;
  cursor: crosshair;
}

.usage-chart--small {
  flex: none;
  width: 96px;
  height: 28px;
  cursor: inherit;
}

.usage-chart:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 4px;
  border-radius: 4px;
}

.grid {
  stroke: var(--border);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
}

.chosen {
  fill: var(--bg-hover);
}

.bar {
  fill: var(--accent);
}

.up {
  fill: none;
  stroke: var(--warning);
  stroke-width: 1.6;
  stroke-dasharray: 4 3;
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
}

/* Sets the line off from the bars it crosses. */
.up--edge {
  stroke: var(--bg-surface);
  stroke-width: 4;
  stroke-dasharray: none;
}

.usage-chart--small .up {
  stroke-width: 1;
  stroke-dasharray: 2 2;
}

/* Leaves the numbers beside it their line. */
@media (max-width: 480px) {
  .usage-chart--small {
    width: 64px;
  }
}
</style>
