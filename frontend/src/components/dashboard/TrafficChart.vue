<script setup lang="ts">
import { computed } from 'vue'
import type { TrafficFrame } from '../../types/api'

// Dependency-free dual-series area chart: download filled in the accent,
// upload as a line in the warning colour. Newest sample on the right; the
// window is padded on the left so the chart scrolls in rather than stretching.
const props = defineProps<{
  history: TrafficFrame[]
  capacity: number
  label: string
  /** Sample index (in the padded window) under the pointer, or null. */
  cursor?: number | null
  /** Id of the element that explains the keyboard controls. */
  describedby?: string
  /** Spoken value for the slider: the selected sample, or "live". */
  valuetext?: string
}>()

const emit = defineEmits<{ hover: [index: number | null] }>()

const W = 600
const H = 120
const PAD_TOP = 8

const samples = computed(() => {
  const pad = Math.max(0, props.capacity - props.history.length)
  return [...Array<TrafficFrame | null>(pad).fill(null), ...props.history]
})

const peak = computed(() => {
  let max = 1024
  for (const s of props.history) max = Math.max(max, s.down, s.up)
  return max
})

function points(key: 'up' | 'down'): Array<[number, number]> {
  const n = samples.value.length
  const step = n > 1 ? W / (n - 1) : W
  const out: Array<[number, number]> = []
  samples.value.forEach((s, i) => {
    if (!s) return
    const y = H - (s[key] / peak.value) * (H - PAD_TOP)
    out.push([i * step, y])
  })
  return out
}

function linePath(pts: Array<[number, number]>): string {
  return pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('')
}

const downLine = computed(() => linePath(points('down')))
const downArea = computed(() => {
  const pts = points('down')
  if (pts.length < 2) return ''
  return `${linePath(pts)}L${pts[pts.length - 1][0].toFixed(1)} ${H}L${pts[0][0].toFixed(1)} ${H}Z`
})
const upLine = computed(() => linePath(points('up')))

const step = computed(() => (samples.value.length > 1 ? W / (samples.value.length - 1) : W))
const cursorPoint = computed(() => {
  const i = props.cursor
  if (i == null) return null
  const s = samples.value[i]
  if (!s) return null
  const y = (v: number) => H - (v / peak.value) * (H - PAD_TOP)
  return { x: i * step.value, down: y(s.down), up: y(s.up) }
})

/**
 * Keyboard inspection: ←/→ step through samples (starting from the newest),
 * Home/End jump to the ends, PageUp/PageDown move 10 s, Esc resumes.
 */
function onKey(e: KeyboardEvent) {
  const n = samples.value.length
  const first = n - props.history.length
  if (props.history.length === 0) return
  const at = props.cursor ?? n - 1
  let next: number | null
  switch (e.key) {
    case 'ArrowLeft':
      next = props.cursor == null ? n - 1 : Math.max(first, at - 1)
      break
    case 'ArrowRight':
      next = Math.min(n - 1, at + 1)
      break
    case 'PageUp':
      next = Math.max(first, at - 10)
      break
    case 'PageDown':
      next = Math.min(n - 1, at + 10)
      break
    case 'Home':
      next = first
      break
    case 'End':
      next = n - 1
      break
    case 'Escape':
      next = null
      break
    default:
      return
  }
  e.preventDefault()
  emit('hover', next)
}

function onMove(e: PointerEvent) {
  const el = e.currentTarget as SVGSVGElement
  const box = el.getBoundingClientRect()
  if (box.width <= 0) return
  const frac = Math.min(Math.max((e.clientX - box.left) / box.width, 0), 1)
  const i = Math.round(frac * (samples.value.length - 1))
  emit('hover', samples.value[i] ? i : null)
}
</script>

<template>
  <svg
    class="traffic-chart"
    :viewBox="`0 0 ${W} ${H}`"
    preserveAspectRatio="none"
    role="slider"
    :aria-label="label"
    :aria-describedby="describedby"
    aria-orientation="horizontal"
    :aria-valuemin="samples.length - history.length"
    :aria-valuemax="samples.length - 1"
    :aria-valuenow="cursor ?? samples.length - 1"
    :aria-valuetext="valuetext"
    tabindex="0"
    @keydown="onKey"
    @blur="emit('hover', null)"
    @pointermove="onMove"
    @pointerdown="onMove"
    @pointerleave="emit('hover', null)"
  >
    <defs>
      <linearGradient id="traffic-down-fill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.35" />
        <stop offset="100%" stop-color="var(--accent)" stop-opacity="0" />
      </linearGradient>
    </defs>
    <line v-for="i in 3" :key="i" class="gridline" x1="0" :x2="W" :y1="(H / 4) * i" :y2="(H / 4) * i" />
    <path v-if="downArea" :d="downArea" fill="url(#traffic-down-fill)" />
    <path v-if="downLine" :d="downLine" class="line-down" />
    <path v-if="upLine" :d="upLine" class="line-up" />
    <g v-if="cursorPoint" class="cursor">
      <line :x1="cursorPoint.x" :x2="cursorPoint.x" y1="0" :y2="H" class="cursor-line" />
      <line :x1="cursorPoint.x" :x2="cursorPoint.x" :y1="cursorPoint.down" :y2="cursorPoint.down + 0.01" class="dot dot-down" />
      <line :x1="cursorPoint.x" :x2="cursorPoint.x" :y1="cursorPoint.up" :y2="cursorPoint.up + 0.01" class="dot dot-up" />
    </g>
  </svg>
</template>

<style scoped>
.traffic-chart {
  display: block;
  width: 100%;
  height: 140px;
  overflow: visible;
}

.gridline {
  stroke: var(--border);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
}

.line-down,
.line-up {
  fill: none;
  stroke-width: 1.6;
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
}

.line-down {
  stroke: var(--accent);
}

.line-up {
  stroke: var(--warning);
  stroke-dasharray: 4 3;
}

.traffic-chart {
  touch-action: pan-y;
  cursor: crosshair;
  outline: none;
}

.traffic-chart:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 4px;
  border-radius: 4px;
}

.cursor-line {
  stroke: var(--text-muted);
  stroke-width: 1;
  stroke-dasharray: 2 2;
  vector-effect: non-scaling-stroke;
}

/* Zero-length round-capped lines: circles that stay round under preserveAspectRatio="none". */
.dot {
  stroke-width: 8;
  stroke-linecap: round;
  vector-effect: non-scaling-stroke;
}

.dot-down {
  stroke: var(--accent);
}

.dot-up {
  stroke: var(--warning);
}
</style>
