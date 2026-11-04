<script setup lang="ts">
import { computed } from 'vue'
import type { DelaySample } from '../../types/api'

// Recent delays, newest right. Failed samples (delay 0) drop to a red tick.
const props = defineProps<{ history: DelaySample[] }>()

const W = 56
const H = 16
const points = computed(() => {
  const h = props.history.slice(-10)
  if (h.length === 0) return { line: '', fails: [] as number[] }
  const ok = h.filter((s) => s.delay > 0).map((s) => s.delay)
  const max = Math.max(...ok, 100)
  const step = h.length > 1 ? W / (h.length - 1) : W
  const fails: number[] = []
  let line = ''
  h.forEach((s, i) => {
    const x = h.length > 1 ? i * step : W / 2
    if (s.delay <= 0) {
      fails.push(x)
      return
    }
    const y = H - 2 - (s.delay / max) * (H - 4)
    line += `${line && h[i - 1]?.delay > 0 ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`
  })
  return { line, fails }
})
</script>

<template>
  <svg class="spark" :viewBox="`0 0 ${W} ${H}`" :width="W" :height="H" aria-hidden="true">
    <path v-if="points.line" :d="points.line" class="line" />
    <line v-for="x in points.fails" :key="x" :x1="x" :x2="x" :y1="H - 5" :y2="H" class="fail" />
  </svg>
</template>

<style scoped>
.spark {
  display: block;
  overflow: visible;
}

.line {
  fill: none;
  stroke: var(--accent);
  stroke-width: 1.4;
  stroke-linejoin: round;
}

.fail {
  stroke: var(--danger);
  stroke-width: 2;
}
</style>
