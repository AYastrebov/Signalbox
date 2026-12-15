<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import type { FlowGraph, FlowMetric, FlowNode } from '../../utils/flow'
import { layoutFlow, DEFAULT_LAYOUT, type NodeBox } from '../../utils/flowLayout'
import { useSettingsStore } from '../../stores/settings'
import { formatBytes, formatNumber, formatRate } from '../../utils/format'
import { exitLabel } from '../../utils/direct-routes'
import { flowLink, columnLabel, hopsText, nodeName, shortName } from './flowLinks'

const props = defineProps<{ graph: FlowGraph; metric: FlowMetric }>()

const { t } = useI18n()
const router = useRouter()
const settings = useSettingsStore()

const TOP = 12 // a little room above the first node
const layout = computed(() => layoutFlow(props.graph, props.metric))
const viewH = computed(() => layout.value.height + TOP + 12)
const W = DEFAULT_LAYOUT.width
const LABEL = DEFAULT_LAYOUT.labelWidth

const active = shallowRef<string | null>(null)
const activeBox = computed(() => (active.value ? (layout.value.nodes.get(active.value) ?? null) : null))

const rate = (n: number) => formatRate(n, settings.byteUnits)
const valueOf = (n: FlowNode) =>
  n.idle
    ? t('dashboard.flow.idle')
    : props.metric === 'rate'
      ? rate(n.rate)
      : t('dashboard.flow.conn', { n: formatNumber(n.count) })

function clip(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function ariaLabel(n: FlowNode) {
  const column = columnLabel(n.column)
  if (n.idle) return t('dashboard.flow.nodeIdle', { column, name: nodeName(n) })
  return t(
    'dashboard.flow.node',
    { column, name: nodeName(n), rate: rate(n.rate), n: formatNumber(n.count), bytes: formatBytes(n.bytes, settings.byteUnits) },
    n.count,
  )
}

function bandTitle(b: (typeof layout.value.bands)[number]) {
  const p = b.path
  const route = [p.listener, p.group, exitLabel(p.exit)].filter(Boolean).join(' → ')
  return t('dashboard.flow.band', { route, rate: rate(p.rate), n: formatNumber(p.count) }, p.count)
}

function open(n: FlowNode) {
  void router.push(flowLink(n))
}

function onKey(e: KeyboardEvent, n: FlowNode) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    open(n)
  }
}

/** Where the label and hit area sit relative to the node bar. */
function labelX(b: NodeBox) {
  if (b.node.column === 'listener') return b.x - 10
  return b.x + b.w + 10
}

function hit(b: NodeBox) {
  // Mouse and keyboard only: touch screens get RouteFlowList (RouteFlowCard).
  const h = Math.max(b.h, 30)
  const y = b.y + TOP - (h - b.h) / 2
  if (b.node.column === 'listener') return { x: b.x - LABEL + 6, y, w: LABEL - 6 + b.w, h }
  if (b.node.column === 'exit') return { x: b.x, y, w: LABEL - 6 + b.w, h }
  return { x: b.x - 8, y, w: 150, h }
}

// Above the node by default; below it for nodes in the top part of the
// diagram, where the card (overflow: hidden) would clip it.
const tooltipBelow = computed(() => {
  const b = activeBox.value
  return !!b && (b.y + TOP) / viewH.value < 0.45
})
const tooltipStyle = computed(() => {
  const b = activeBox.value
  if (!b) return {}
  const x = ((b.x + b.w / 2) / W) * 100
  const y = ((tooltipBelow.value ? b.y + b.h + TOP : b.y + TOP) / viewH.value) * 100
  return { left: `${Math.min(Math.max(x, 12), 88)}%`, top: `${y}%` }
})
</script>

<template>
  <div class="flow" :class="{ hovering: active }">
    <svg
      class="flow-svg"
      :viewBox="`0 0 ${W} ${viewH}`"
      role="group"
      :aria-label="t('dashboard.flow.diagramLabel')"
    >
      <defs>
        <pattern id="flow-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" class="hatch-bg" />
          <line x1="0" y1="0" x2="0" y2="6" class="hatch-line" />
        </pattern>
      </defs>

      <g :transform="`translate(0 ${TOP})`" aria-hidden="true">
        <path
          v-for="b in layout.bands"
          :key="b.path.key"
          class="band"
          :class="{
            hl: active && b.through.includes(active),
            dim: active && !b.through.includes(active),
            reject: b.path.exit === 'REJECT',
          }"
          :d="b.d"
          :style="{ strokeWidth: `${b.thickness + (active && b.through.includes(active) ? 2 : 0)}px` }"
        >
          <title>{{ bandTitle(b) }}</title>
        </path>
      </g>

      <g
        v-for="b in layout.nodes.values()"
        :key="b.node.id"
        class="node"
        :class="[b.node.column, { idle: b.node.idle, reject: b.node.reject, on: active === b.node.id }]"
        tabindex="0"
        role="link"
        :aria-label="ariaLabel(b.node)"
        @click="open(b.node)"
        @keydown="onKey($event, b.node)"
        @mouseenter="active = b.node.id"
        @mouseleave="active = null"
        @focus="active = b.node.id"
        @blur="active = null"
      >
        <rect class="hit" v-bind="{ x: hit(b).x, y: hit(b).y, width: hit(b).w, height: hit(b).h }" />
        <rect class="bar" :x="b.x" :y="b.y + TOP" :width="b.w" :height="b.h" rx="2" />
        <template v-if="b.node.column === 'group'">
          <!-- Beside the bar, on a halo: above it, labels collide with the node above. -->
          <text class="name group-name" :x="b.x + b.w + 6" :y="b.y + TOP + b.h / 2 + 4">{{ clip(b.node.name, 18) }}</text>
        </template>
        <template v-else>
          <text
            class="name"
            :x="labelX(b)"
            :y="b.y + TOP + b.h / 2 - 2"
            :text-anchor="b.node.column === 'listener' ? 'end' : 'start'"
          >{{ clip(shortName(b.node), 22) }}</text>
          <text
            class="value"
            :x="labelX(b)"
            :y="b.y + TOP + b.h / 2 + 12"
            :text-anchor="b.node.column === 'listener' ? 'end' : 'start'"
          >{{ b.node.protocol ? `${b.node.protocol} · ` : '' }}{{ valueOf(b.node) }}</text>
        </template>
      </g>
    </svg>

    <div v-if="activeBox" class="tooltip" :class="{ below: tooltipBelow }" :style="tooltipStyle" aria-hidden="true">
      <strong class="tt-name">{{ shortName(activeBox.node) }}</strong>
      <span class="tt-kind">{{ columnLabel(activeBox.node.column) }}{{ activeBox.node.protocol ? ` · ${activeBox.node.protocol}` : '' }}</span>
      <span v-if="activeBox.node.hops" class="tt-kind" data-test="tt-hops">{{ hopsText(activeBox.node.hops) }}</span>
      <template v-if="activeBox.node.idle">
        <span class="tt-row">{{ t('dashboard.flow.tooltip.none') }}</span>
      </template>
      <template v-else>
        <span class="tt-row"><span>{{ t('dashboard.flow.tooltip.rate') }}</span><span class="mono">{{ rate(activeBox.node.rate) }}</span></span>
        <span class="tt-row"><span>{{ t('dashboard.flow.tooltip.open') }}</span><span class="mono">{{ formatNumber(activeBox.node.count) }}</span></span>
        <span class="tt-row"><span>{{ t('dashboard.flow.tooltip.moved') }}</span><span class="mono">{{ formatBytes(activeBox.node.bytes, settings.byteUnits) }}</span></span>
      </template>
    </div>

    <table class="visually-hidden">
      <caption>{{ t('dashboard.flow.table.caption') }}</caption>
      <thead>
        <tr>
          <th scope="col">{{ t('dashboard.flow.table.column') }}</th>
          <th scope="col">{{ t('dashboard.flow.table.name') }}</th>
          <th scope="col">{{ t('dashboard.flow.table.rate') }}</th>
          <th scope="col">{{ t('dashboard.flow.table.open') }}</th>
          <th scope="col">{{ t('dashboard.flow.table.moved') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="b in layout.nodes.values()" :key="b.node.id">
          <td>{{ columnLabel(b.node.column) }}</td>
          <td>{{ nodeName(b.node) }}</td>
          <td>{{ b.node.idle ? t('dashboard.flow.idle') : rate(b.node.rate) }}</td>
          <td>{{ formatNumber(b.node.count) }}</td>
          <td>{{ formatBytes(b.node.bytes, settings.byteUnits) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.flow {
  position: relative;
}

.flow-svg {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
}

.band {
  fill: none;
  stroke: var(--accent);
  stroke-opacity: 0.32;
  transition: stroke-width 0.6s ease, stroke-opacity 0.2s ease;
}

.band.reject {
  stroke: url(#flow-hatch);
  stroke-opacity: 0.8;
}

.band.dim {
  stroke-opacity: 0.08;
}

.band.hl {
  stroke-opacity: 0.7;
}

.hatch-bg {
  fill: var(--bg-surface);
}

.hatch-line {
  stroke: var(--danger);
  stroke-width: 3;
}

.node {
  cursor: pointer;
  outline: none;
}

.hit {
  fill: transparent;
}

.bar {
  /* No geometry transition: bands move instantly, and tweened bars would drift off them. */
  fill: var(--accent);
}

.node.idle .bar {
  fill: none;
  stroke: var(--text-muted);
  stroke-width: 1.5;
  stroke-dasharray: 3 2;
}

.node.reject .bar {
  fill: url(#flow-hatch);
  stroke: var(--danger);
  stroke-width: 1;
}

.node.group .bar {
  fill: var(--text-secondary);
}

.name {
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 600;
  fill: var(--text-primary);
  paint-order: stroke;
  stroke: var(--bg-surface);
  stroke-width: 4px;
  stroke-linejoin: round;
}

.group-name {
  stroke-width: 6px;
}

.value {
  font-family: var(--font-mono);
  font-size: 11px;
  fill: var(--text-muted);
}

.node.idle .name {
  fill: var(--text-muted);
  font-weight: 400;
}

.node.on .name,
.node:focus-visible .name {
  fill: var(--accent);
  text-decoration: underline;
}

.node:focus-visible .bar {
  stroke: var(--accent);
  stroke-width: 3;
}

.node.on .bar {
  filter: drop-shadow(0 0 4px var(--accent-glow-strong));
}

.tooltip {
  position: absolute;
  transform: translate(-50%, calc(-100% - 10px));
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 170px;
  padding: 10px 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  box-shadow: var(--shadow-card);
  pointer-events: none;
  z-index: 5;
  font-size: 0.76rem;
}

.tooltip.below {
  transform: translate(-50%, 10px);
}

.tt-name {
  font-family: var(--font-mono);
  color: var(--text-primary);
}

.tt-kind {
  color: var(--text-muted);
  font-size: 0.7rem;
  margin-bottom: 4px;
}

.tt-row {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  color: var(--text-secondary);
}

.mono {
  font-family: var(--font-mono);
  color: var(--text-primary);
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

@media (prefers-reduced-motion: reduce) {
  .band {
    transition: none;
  }
}
</style>
