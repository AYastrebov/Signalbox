<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { copyText, selectContents } from '../../lib/clipboard'
import type { Connection } from '../../types/api'
import type { Rate } from '../../utils/rates'
import { useSettingsStore } from '../../stores/settings'
import { formatBytes, formatRate, formatSince } from '../../utils/format'
import { destinationLabel, sourceLabel } from '../../utils/connections'
import RouteBreadcrumbs from './RouteBreadcrumbs.vue'

const props = defineProps<{
  /** The latest snapshot of the selected connection (kept after it closes). */
  connection: Connection
  /** No longer present in the newest frame. */
  gone: boolean
  closing: boolean
  closeError: string | null
  rate: Rate | undefined
  latestGeneration: number
  now: number
}>()

const emit = defineEmits<{
  dismiss: []
  closeConnection: [id: string]
}>()

const settings = useSettingsStore()
const heading = useTemplateRef<HTMLElement>('heading')
const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const pre = useTemplateRef<HTMLElement>('pre')
const copyState = shallowRef<'idle' | 'copied' | 'manual'>('idle')
// Whatever had focus when the drawer opened (the row or card); focus goes back there.
let opener: HTMLElement | null = null

const c = computed(() => props.connection)
const m = computed(() => c.value.metadata)

const rows = computed(() => {
  const meta = m.value
  const list: [string, string][] = [
    ['Id', c.value.id],
    ['Network', meta.network],
    ['Listener', `${meta.inboundName} (${meta.type})`],
    ['Source', sourceLabel(c.value)],
    ['Destination', destinationLabel(c.value)],
  ]
  if (meta.sniffHost) list.push(['Sniffed host', meta.sniffHost])
  if (meta.remoteDestination) list.push(['Remote', meta.remoteDestination])
  if (meta.shoesOriginalDestination && meta.shoesOriginalDestination !== meta.remoteDestination) {
    list.push(['Original', meta.shoesOriginalDestination])
  }
  if (meta.dnsMode) list.push(['DNS mode', meta.dnsMode])
  if (meta.process) list.push(['Process', meta.processPath || meta.process])
  list.push(['Rule', c.value.rulePayload || c.value.rule])
  list.push([
    'Started',
    `${formatSince(c.value.start, props.now, settings.dateFormat === 'relative' ? 'locale' : settings.dateFormat)} · ${formatSince(c.value.start, props.now, 'relative')} ago`,
  ])
  list.push([
    'Config generation',
    `${c.value.shoesGeneration}${c.value.shoesGeneration < props.latestGeneration ? ' (pre-reload: follows the old config)' : ''}`,
  ])
  return list
})

function fmtRate(v: number | null | undefined) {
  return v == null ? '—' : formatRate(v, settings.byteUnits)
}

const json = computed(() => JSON.stringify(c.value, null, 2))

async function copy() {
  if (await copyText(json.value)) {
    copyState.value = 'copied'
    setTimeout(() => (copyState.value = 'idle'), 1500)
    return
  }
  // No clipboard access (plain HTTP): select the JSON for a manual copy.
  if (pre.value) selectContents(pre.value)
  copyState.value = 'manual'
}

function formatElapsed(us: number) {
  return us < 1000 ? `${us} µs` : us < 1_000_000 ? `${(us / 1000).toFixed(1)} ms` : `${(us / 1_000_000).toFixed(2)} s`
}

/** Clicks on the ::backdrop land on the <dialog> itself; the panel fills the rest. */
function onDialogClick(e: MouseEvent) {
  if (e.target === dialog.value) emit('dismiss')
}

onMounted(() => {
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  // A modal <dialog> traps focus, makes the page inert and handles Esc (cancel).
  if (dialog.value && !dialog.value.open) dialog.value.showModal()
  void nextTick(() => heading.value?.focus())
})
onBeforeUnmount(() => {
  dialog.value?.close()
  if (opener?.isConnected) opener.focus()
})
watch(
  () => props.connection.id,
  () => void nextTick(() => heading.value?.focus()),
)
</script>

<template>
  <dialog
    ref="dialog"
    class="drawer"
    aria-labelledby="conn-drawer-title"
    @cancel.prevent="emit('dismiss')"
    @click="onDialogClick"
  >
  <div class="drawer-panel">
    <header class="drawer-head">
      <div class="head-text">
        <h2 id="conn-drawer-title" ref="heading" class="drawer-title" tabindex="-1">{{ destinationLabel(c) }}</h2>
        <p class="drawer-sub">
          <span v-if="gone" class="state closed">Closed</span>
          <span v-else-if="closing" class="state closing">Closing…</span>
          <span v-else class="state open">Open</span>
          <span class="mono">{{ m.network }}</span>
        </p>
      </div>
      <button type="button" class="icon-btn" aria-label="Close details" @click="emit('dismiss')">×</button>
    </header>

    <div class="drawer-body">
      <section class="block">
        <h3 class="block-title">Route</h3>
        <RouteBreadcrumbs :connection="c" wrap />
      </section>

      <section class="block stats">
        <div class="stat">
          <span class="stat-label">↓ now</span>
          <span class="stat-value down">{{ gone ? '—' : fmtRate(rate?.downRate) }}</span>
        </div>
        <div class="stat">
          <span class="stat-label">↑ now</span>
          <span class="stat-value up">{{ gone ? '—' : fmtRate(rate?.upRate) }}</span>
        </div>
        <div class="stat">
          <span class="stat-label">↓ total</span>
          <span class="stat-value">{{ formatBytes(c.download, settings.byteUnits) }}</span>
        </div>
        <div class="stat">
          <span class="stat-label">↑ total</span>
          <span class="stat-value">{{ formatBytes(c.upload, settings.byteUnits) }}</span>
        </div>
      </section>

      <section class="block">
        <h3 class="block-title">Details</h3>
        <dl class="kv">
          <template v-for="[k, v] in rows" :key="k">
            <dt>{{ k }}</dt>
            <dd>{{ v || '—' }}</dd>
          </template>
        </dl>
      </section>

      <section v-if="c.notes?.length" class="block">
        <h3 class="block-title">Setup notes</h3>
        <ol class="timeline">
          <li v-for="(n, i) in c.notes" :key="i" class="note">
            <span class="note-time">+{{ formatElapsed(n.elapsedUs) }}</span>
            <span class="note-phase">{{ n.phase }}</span>
            <span class="note-text">{{ n.text }}</span>
          </li>
        </ol>
      </section>

      <section class="block">
        <div class="json-head">
          <h3 class="block-title">Raw JSON</h3>
          <button type="button" class="btn small" @click="copy">{{ copyState === 'copied' ? 'Copied' : 'Copy' }}</button>
        </div>
        <p v-if="copyState === 'manual'" class="copy-hint" role="status">
          Clipboard access isn't available here (the panel isn't on HTTPS). The JSON is selected: press Ctrl+C or ⌘C.
        </p>
        <pre ref="pre" class="json">{{ json }}</pre>
      </section>
    </div>

    <footer class="drawer-foot">
      <p v-if="closeError" class="close-error" role="alert">{{ closeError }}</p>
      <button
        type="button"
        class="btn danger"
        :disabled="gone || closing"
        @click="emit('closeConnection', c.id)"
      >
        {{ gone ? 'Connection closed' : closing ? 'Closing…' : 'Close connection' }}
      </button>
    </footer>
  </div>
  </dialog>
</template>

<style scoped>
.drawer {
  /* Reset the UA <dialog> box: a full-height panel pinned to the right. */
  position: fixed;
  inset: 0 0 0 auto;
  margin: 0;
  padding: 0;
  border: none;
  max-width: none;
  max-height: none;
  height: 100dvh;
  width: min(460px, 100vw);
  color: inherit;
  background: var(--bg-primary);
  border-left: 1px solid var(--border);
  box-shadow: var(--shadow-card);
  animation: slide-in 0.2s ease both;
}

.drawer::backdrop {
  background: var(--scrim);
}

.drawer-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding-top: env(safe-area-inset-top, 0px);
  padding-bottom: env(safe-area-inset-bottom, 0px);
}

.copy-hint {
  margin: 0 0 8px;
  font-size: 0.74rem;
  color: var(--warning);
}

@keyframes slide-in {
  from {
    transform: translateX(24px);
    opacity: 0;
  }
}

/* Reduced motion: the drawer fades in (the global fade-in has no movement there). */
@media (prefers-reduced-motion: reduce) {
  .drawer {
    animation: fade-in 0.2s ease both;
  }
}

.drawer-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 20px 20px 14px;
  border-bottom: 1px solid var(--border);
}

.head-text {
  flex: 1;
  min-width: 0;
}

.drawer-title {
  font-family: var(--font-mono);
  font-size: 0.95rem;
  font-weight: 600;
  color: var(--text-primary);
  overflow-wrap: anywhere;
  outline: none;
}

.drawer-sub {
  display: flex;
  gap: 10px;
  align-items: center;
  margin-top: 6px;
  font-size: 0.75rem;
  color: var(--text-muted);
}

.state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 500;
}

.state::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.state.open {
  color: var(--online);
}

.state.closing {
  color: var(--warning);
}

.state.closed {
  color: var(--text-muted);
}

.icon-btn {
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 1.2rem;
  cursor: pointer;
}

.drawer-body {
  flex: 1;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.block-title {
  margin-bottom: 8px;
  font-family: var(--font-mono);
  font-size: 0.68rem;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted);
}

.stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 12px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.stat-label {
  font-size: 0.7rem;
  color: var(--text-muted);
}

.stat-value {
  font-family: var(--font-mono);
  font-size: 0.9rem;
  color: var(--text-primary);
}

.down {
  color: var(--accent);
}

.up {
  color: var(--warning);
}

.kv {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 6px 14px;
  font-size: 0.8rem;
}

.kv dt {
  color: var(--text-muted);
}

.kv dd {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.76rem;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.timeline {
  list-style: none;
  padding: 0;
  margin: 0;
  border-left: 1px solid var(--border-accent);
}

.note {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr);
  gap: 2px 10px;
  padding: 4px 0 8px 12px;
  position: relative;
  font-size: 0.76rem;
}

.note::before {
  content: '';
  position: absolute;
  left: -4px;
  top: 9px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
}

.note-time {
  font-family: var(--font-mono);
  color: var(--text-muted);
}

.note-phase {
  font-family: var(--font-mono);
  color: var(--accent);
}

.note-text {
  grid-column: 2;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.json-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.json {
  margin: 0;
  padding: 12px;
  max-height: 320px;
  overflow: auto;
  background: var(--bg-deep);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--text-secondary);
}

.drawer-foot {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px 20px;
  border-top: 1px solid var(--border);
}

.close-error {
  font-size: 0.78rem;
  color: var(--danger);
}

.btn {
  min-height: 44px;
  padding: 8px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 500;
  cursor: pointer;
}

.btn.small {
  min-height: 32px;
  padding: 4px 10px;
  font-size: 0.75rem;
}

@media (max-width: 768px) {
  /* Small text, full-size hit target on touch screens. */
  .btn.small {
    min-height: 44px;
    min-width: 44px;
  }
}

.btn.danger {
  border-color: var(--danger);
  color: var(--danger);
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
