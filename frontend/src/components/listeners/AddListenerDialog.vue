<script setup lang="ts">
// Adding a listener, steps 1 and 4 of spec 27's "Adding a listener", as spec 35 shortened it: four
// recommended presets with a line each, and under More protocols the other presets, a WireGuard
// server's own file (spec 32, stage 4), an empty protocol form or a TUN device, and the routing (everything direct, a rule group, or through
// an exit, spec 27 "Routing a listener through exits"). It
// builds the entry, keys included, and hands it to the page, whose form does the address and
// the fields.
import { computed, nextTick, shallowRef, watch } from 'vue'
import MoreOptions from '../forms/MoreOptions.vue'
import { useI18n } from 'vue-i18n'
import { splitGuard, withGuard } from '../../forms/guard'
import { freeName, freePort, PRESETS, type PortUse } from '../../forms/presets'
import { protocolSpec, SERVER_PROTOCOLS, type Generators, type QuickField } from '../../forms/registry'
import { importServer, type ConfFile, type Message } from '../../forms/wireguard-conf'
import type { ImportedClient } from '../../types/hub'
import ConfImport, { confProblem } from '../forms/ConfImport.vue'
import { routeThroughExit } from '../forms/RouteChoice.vue'

const props = defineProps<{
  open: boolean
  generators: Generators
  /** Policy rule groups from every source, by name. */
  ruleGroups: string[]
  /** Client groups (exits) from every source, by name. */
  exitGroups?: string[]
  /** Every port and range in use, in any source (the controller's included). */
  usedPorts: PortUse[]
  existingNames: string[]
  /** Tunnel networks other listeners and devices use, in CIDR. */
  usedNetworks?: string[]
  /** The hub has TUN forms (`forms-server-all`). */
  tunForms?: boolean
  /** Device names other TUN entries use. */
  tunDevices?: string[]
  /** Has the hub remember an imported server's clients. */
  saveClients?: (clients: ImportedClient[]) => Promise<void>
}>()
/** What the form needs to know about where the entry came from. */
export interface AddedFrom {
  certificate: boolean
  noteKey?: string
  notes?: Message[]
  /** A preset's short form: what it asks beyond the name and the port. */
  quick?: readonly QuickField[]
  /** A TUN device rather than a listener. */
  kind?: 'server' | 'tun'
}
const emit = defineEmits<{ create: [entry: Record<string, unknown>, from: AddedFrom]; close: [] }>()
const { t } = useI18n()

/** The wrapper only (TLS) has no empty form of its own. */
const PROTOCOLS = SERVER_PROTOCOLS.filter((p) => p.type !== 'tls')
const RECOMMENDED = PRESETS.filter((p) => p.recommended)
const OTHER_PRESETS = PRESETS.filter((p) => !p.recommended)

const start = shallowRef<string>(`preset:${RECOMMENDED[0].id}`)
/** More protocols is open: closed until asked for, or when the choice made last time is inside. */
const more = shallowRef(false)
const inMore = () => !RECOMMENDED.some((p) => `preset:${p.id}` === start.value)
/** Routing is asked only when there is something to choose. */
const routes = computed(() => props.ruleGroups.length + (props.exitGroups?.length ?? 0) > 0)
/** `''` is everything direct, `group:<name>` a rule group, `exit:<name>` through an exit. */
const route = shallowRef('')
/** The files to import. They hold private keys: gone once the dialog closes. */
const files = shallowRef<ConfFile[]>([])
const busy = shallowRef(false)
const error = shallowRef<string | null>(null)
const dialog = shallowRef<HTMLDialogElement | null>(null)
const heading = shallowRef<HTMLElement | null>(null)

watch(
  () => props.open,
  async (open) => {
    const el = dialog.value
    if (!el) return
    files.value = []
    if (open) {
      error.value = null
      busy.value = false
      more.value = inMore()
      // A group or an exit chosen last time may be gone.
      if (!routes.value) route.value = ''
      if (!el.open) {
        if (typeof el.showModal === 'function') el.showModal()
        else el.setAttribute('open', '')
      }
      await nextTick()
      heading.value?.focus()
    } else if (el.open) {
      if (typeof el.close === 'function') el.close()
      else el.removeAttribute('open')
    }
  },
  { flush: 'post' },
)

// The last problem was with another choice, or other files.
watch([start, files], () => (error.value = null))

const ctx = computed(() => ({ usedPorts: props.usedPorts, existingNames: props.existingNames, usedNetworks: props.usedNetworks ?? [] }))

async function build(): Promise<{ entry: Record<string, unknown>; from: AddedFrom }> {
  const [kind, id] = start.value.split(':')
  if (kind === 'preset') {
    const preset = PRESETS.find((p) => p.id === id)!
    return { entry: await preset.build(props.generators, ctx.value), from: { certificate: !!preset.certificate, noteKey: preset.noteKey, quick: preset.quick } }
  }
  if (kind === 'import') {
    const publicOf = async (private_key: string) => (await props.generators.generate('wireguard-public-key', { private_key })).public_key
    const { entry, clients, notes } = await importServer(files.value, { ...ctx.value, publicOf })
    if (clients.length) await props.saveClients?.(clients)
    return { entry, from: { certificate: false, notes: notes.map((n) => ({ ...n, key: `forms.import.note.${n.key}` })) } }
  }
  if (kind === 'tun') {
    let n = 0
    while (props.tunDevices?.includes(`tun${n}`)) n++
    // A private /24 per device, so two TUNs don't overlap.
    return {
      entry: { name: freeName('tun', props.existingNames), device_name: `tun${n}`, address: `10.${200 + (n % 50)}.0.1`, netmask: '255.255.255.0' },
      from: { certificate: false, kind: 'tun' },
    }
  }
  const spec = protocolSpec(id)!
  return {
    entry: {
      name: freeName(spec.type, props.existingNames),
      address: `0.0.0.0:${freePort(props.usedPorts)}`,
      ...(spec.transport === 'quic' ? { transport: 'quic', quic_settings: {} } : {}),
      // WireGuard has no implicit routing (validate.rs:1022-1027): start from everything direct.
      ...(spec.type === 'wireguard' ? { rules: 'allow-all-direct' } : {}),
      protocol: { type: spec.type },
    },
    from: { certificate: false },
  }
}

async function next() {
  busy.value = true
  error.value = null
  try {
    const { entry, from } = await build()
    // A rule group by name, as a `rules` list (shoes-config-model.md §5); an exit as one
    // match-all rule through it; direct is no `rules` key (WireGuard's explicit one stays). A
    // preset's guard stays ahead of either.
    const [how, ...rest] = route.value.split(':')
    const name = rest.join(':')
    const rules = how === 'group' ? [name] : how === 'exit' ? routeThroughExit(name) : undefined
    const { guard, resolver } = splitGuard(entry.rules)
    emit('create', rules ? { ...entry, rules: withGuard(guard, rules, resolver) } : entry, from)
  } catch (e) {
    error.value = start.value === 'import:' ? confProblem(t, e) : t('listeners.addDialog.failed', { message: e instanceof Error ? e.message : String(e) })
  } finally {
    busy.value = false
  }
}

function onCancel(e: Event) {
  e.preventDefault()
  if (!busy.value) emit('close')
}
</script>

<template>
  <dialog ref="dialog" class="add-dialog" aria-labelledby="add-title" :aria-busy="busy" @cancel="onCancel" @close="open && emit('close')">
    <form v-if="open" class="add" @submit.prevent="next">
      <h2 id="add-title" ref="heading" class="add-title" tabindex="-1">{{ t('listeners.addDialog.title') }}</h2>

      <fieldset class="add-group">
        <legend class="add-legend">{{ t('listeners.addDialog.start') }}</legend>
        <label v-for="p in RECOMMENDED" :key="p.id" class="add-option add-option--hinted">
          <input v-model="start" class="add-radio" type="radio" name="add-start" :value="`preset:${p.id}`" :data-test="`preset-${p.id}`" />
          <span class="add-option-text">
            <span>{{ t(p.titleKey) }}</span>
            <small v-if="p.hintKey" class="add-hint">{{ t(p.hintKey) }}</small>
          </span>
        </label>
        <MoreOptions v-model:open="more" class="add-more" :label="t('listeners.addDialog.more')" data-test="add-more">
        <div class="add-more-body">
        <p class="add-sub">{{ t('listeners.addDialog.presets') }}</p>
        <label v-for="p in OTHER_PRESETS" :key="p.id" class="add-option">
          <input v-model="start" class="add-radio" type="radio" name="add-start" :value="`preset:${p.id}`" :data-test="`preset-${p.id}`" />
          <span>{{ t(p.titleKey) }}</span>
        </label>
        <p class="add-sub">{{ t('listeners.addDialog.existing') }}</p>
        <label class="add-option">
          <input v-model="start" class="add-radio" type="radio" name="add-start" value="import:" data-test="start-import" />
          <span>{{ t('listeners.addDialog.import') }}</span>
        </label>
        <ConfImport v-if="start === 'import:'" v-model="files" class="add-import" multiple :hint="t('listeners.addDialog.importHint')" :problem="error" />
        <p class="add-sub">{{ t('listeners.addDialog.protocols') }}</p>
        <label v-for="p in PROTOCOLS" :key="p.type" class="add-option">
          <input v-model="start" class="add-radio" type="radio" name="add-start" :value="`protocol:${p.type}`" :data-test="`protocol-${p.type}`" />
          <span>{{ t(p.titleKey) }}</span>
        </label>
        <template v-if="tunForms">
          <p class="add-sub">{{ t('listeners.addDialog.devices') }}</p>
          <label class="add-option">
            <input v-model="start" class="add-radio" type="radio" name="add-start" value="tun:" data-test="start-tun" />
            <span>{{ t('listeners.addDialog.tun') }}</span>
          </label>
        </template>
        </div>
        </MoreOptions>
      </fieldset>

      <fieldset v-if="routes" class="add-group" data-test="add-routing">
        <legend class="add-legend">{{ t('listeners.addDialog.routing') }}</legend>
        <label class="add-option">
          <input v-model="route" class="add-radio" type="radio" name="add-route" value="" data-test="route-direct" />
          <span>{{ t('listeners.addDialog.direct') }}</span>
        </label>
        <label v-for="g in ruleGroups" :key="g" class="add-option">
          <input v-model="route" class="add-radio" type="radio" name="add-route" :value="`group:${g}`" :data-test="`route-${g}`" />
          <span>{{ t('listeners.addDialog.group', { name: g }) }}</span>
        </label>
        <label v-for="g in exitGroups ?? []" :key="`exit:${g}`" class="add-option">
          <input v-model="route" class="add-radio" type="radio" name="add-route" :value="`exit:${g}`" :data-test="`route-exit-${g}`" />
          <span>{{ t('listeners.addDialog.exit', { name: g }) }}</span>
        </label>
      </fieldset>

      <p v-if="error && start !== 'import:'" class="add-error" role="alert" data-test="add-error">{{ error }}</p>
      <p class="add-live" role="status" aria-live="polite">{{ busy && start !== 'import:' ? t('listeners.addDialog.generating') : '' }}</p>

      <div class="add-actions">
        <button type="button" class="ui-btn" :disabled="busy" data-test="add-cancel" @click="emit('close')">{{ t('listeners.addDialog.cancel') }}</button>
        <button type="submit" class="ui-btn ui-btn--tinted" :disabled="busy || (start === 'import:' && !files.length)" data-test="add-next">{{ t('listeners.addDialog.next') }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.add-dialog {
  --btn-bg: var(--bg-elevated);
  margin: auto;
  width: min(92vw, 32rem);
  max-height: 90vh;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-card);
}

.add-dialog::backdrop {
  background: var(--scrim);
  backdrop-filter: blur(2px);
}

.add {
  display: flex;
  flex-direction: column;
  gap: 16px;
  --add-pad: 24px;
  padding: var(--add-pad);
}

.add-title {
  font-size: 1.05rem;
  font-weight: 600;
}

.add-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.add-legend {
  padding: 0 6px;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.add-sub {
  margin: 8px 0 2px;
  font-size: 0.72rem;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.add-option {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
  font-size: 0.86rem;
  cursor: pointer;
}

.add-radio {
  flex-shrink: 0;
  accent-color: var(--accent);
}

/* A recommended preset: its name and, under it, what it's for and what it needs. */
.add-option--hinted {
  align-items: flex-start;
  padding: 8px 0;
}

.add-option--hinted .add-radio {
  margin-top: 0.2em;
}

.add-option-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.add-hint {
  font-size: 0.8rem;
  line-height: 1.4;
  color: var(--text-secondary);
}

.add-more {
  margin-top: 6px;
}

.add-more-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.add-import {
  margin: 2px 0 8px 26px;
}

.add-error {
  margin: 0;
  color: var(--danger);
  font-size: 0.82rem;
}

.add-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

/* Pinned to the dialog's bottom edge while the choices above scroll, as the review dialog's is. */
.add-actions {
  position: sticky;
  bottom: 0;
  z-index: 1;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  /* Bleeds to the dialog's edges by its padding, which narrows on phones. */
  margin: 0 calc(-1 * var(--add-pad)) calc(-1 * var(--add-pad));
  padding: 14px var(--add-pad) max(var(--add-pad), env(safe-area-inset-bottom, 0px));
  border-top: 1px solid var(--border);
  background: var(--bg-surface);
}

@media (max-width: 768px), (pointer: coarse) {
  .add-option {
    min-height: 44px;
  }
}

@media (max-width: 480px) {
  .add {
    --add-pad: 16px;
  }
}
</style>
