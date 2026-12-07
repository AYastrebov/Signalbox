<script setup lang="ts">
// A WireGuard server's `peers`: one card per peer, each with its public key and tunnel
// addresses. "Add client" takes a name: the hub makes the keys, keeps the private one for the
// client's config (Clients, on the Listeners page) and picks the next free address in the
// interface's IPv4 network (spec 32). "Add peer by key" is for a client with a key of its own.
import { computed, onMounted, shallowRef, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHubEntries } from '../../composables/useHubEntries'
import { isObj, siblingsOf, type Obj } from '../../forms/field-shape'
import { WG_PEER_FIELDS } from '../../forms/registry'
import { nextPeerAddress } from '../../forms/wireguard'
import { expand } from '../../lib/schema-walk'
import { pathOf, useForm, useProblems } from './context'
import FieldGroup from './FieldGroup.vue'

const props = defineProps<{
  value: unknown
  segments: string[]
  /** The interface's `addresses`, for a new peer's address. */
  interfaceAddresses?: unknown
}>()
const emit = defineEmits<{ update: [Obj[]] }>()
const { t } = useI18n()
const form = useForm()
const problemId = useId()
const nameId = useId()
const helpId = useId()
const hub = useHubEntries()

const peers = computed<Obj[]>(() => (Array.isArray(props.value) ? props.value.map((p) => (isObj(p) ? p : {})) : []))
const partsOf = (p: Obj) => expand({ $ref: '#/$defs/wireguardPeer' }, siblingsOf(p), form.root)
const at = (i: number) => [...props.segments, String(i)]
const listProblems = useProblems(() => pathOf(props.segments))

const legend = (p: Obj, i: number) => {
  const ips = Array.isArray(p.allowed_ips) ? p.allowed_ips : []
  const name = names.value.get(String(p.public_key))
  if (name && ips.length) return t('forms.peer.legendNamed', { name, address: String(ips[0]) })
  return ips.length ? t('forms.peer.legendAt', { n: i + 1, address: String(ips[0]) }) : t('forms.peer.legend', { n: i + 1 })
}

// A stable key per card, so removing one doesn't hand its local state to the next.
let next = 0
const keys: number[] = []
const keyOf = (i: number) => {
  while (keys.length <= i) keys.push(++next)
  return keys[i]
}

const set = (i: number, v: Obj) => emit('update', peers.value.map((p, j) => (j === i ? v : p)))
function remove(i: number) {
  keys.splice(i, 1)
  emit('update', peers.value.filter((_, j) => j !== i))
}
function add() {
  const address = nextPeerAddress(props.interfaceAddresses, peers.value)
  emit('update', [...peers.value, { public_key: '', allowed_ips: address ? [address] : [] }])
}

/** The names the hub keeps for clients, by public key. */
const names = shallowRef<ReadonlyMap<string, string>>(new Map())
onMounted(async () => {
  try {
    const { listeners } = await hub.clients()
    const known = listeners.flatMap((l) => l.clients).flatMap((c): [string, string][] => (c.name ? [[c.public_key, c.name]] : []))
    names.value = new Map([...known, ...names.value])
  } catch {
    // The cards go by number and address.
  }
})

const name = shallowRef('')
const busy = shallowRef(false)
const error = shallowRef<string | null>(null)
async function addClient() {
  if (busy.value) return
  const called = name.value.trim()
  if (!called) {
    error.value = t('forms.peer.nameNeeded')
    return
  }
  busy.value = true
  error.value = null
  try {
    // Only what the hub needs to pick an address: the form's other values aren't saved yet.
    const listener = { address: '', protocol: { type: 'wireguard', addresses: props.interfaceAddresses ?? [], peers: peers.value } }
    const out = await hub.prepareClient(listener, called)
    const peer = ((out.entry.protocol as Obj).peers as Obj[]).at(-1)!
    names.value = new Map([...names.value, [out.public_key, called]])
    name.value = ''
    emit('update', [...peers.value, peer])
  } catch (e) {
    error.value = e instanceof Error && e.message ? e.message : t('forms.generate.failed')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="peers" :data-section="pathOf(segments)">
    <h3 class="peers-title">{{ t('forms.field.peers') }}</h3>
    <p class="peers-help">{{ t('forms.help.peers') }}</p>
    <p v-for="(p, i) in listProblems.shown()" :id="i === 0 ? problemId : undefined" :key="i" class="peers-error" role="alert">{{ t(p.messageKey, p.params ?? {}) }}</p>
    <fieldset v-for="(peer, i) in peers" :key="keyOf(i)" class="peer" :data-peer="i">
      <legend class="peer-legend">{{ legend(peer, i) }}</legend>
      <div class="peer-actions">
        <button type="button" class="ui-btn ui-btn--danger ui-btn--small" :aria-label="t('forms.peer.removeLabelled', { n: i + 1 })" @click="remove(i)">
          {{ t('forms.target.remove') }}
        </button>
      </div>
      <FieldGroup
        :value="peer"
        :fields="WG_PEER_FIELDS"
        :parts="partsOf(peer)"
        :segments="at(i)"
        :name="`peer-${i}`"
        @update="set(i, $event)"
      />
    </fieldset>
    <div class="peers-client">
      <label class="peers-label" :for="nameId">{{ t('forms.peer.clientName') }}</label>
      <div class="peers-add">
        <input
          :id="nameId"
          v-model="name"
          class="peers-name"
          type="text"
          maxlength="64"
          autocomplete="off"
          :aria-invalid="listProblems.shown().length || error ? 'true' : undefined"
          :aria-describedby="listProblems.shown().length ? `${problemId} ${helpId}` : helpId"
          :data-invalid="listProblems.shown().length ? '' : undefined"
          data-test="client-name"
          @keydown.enter.prevent="addClient"
        />
        <button type="button" class="ui-btn ui-btn--tinted" :aria-disabled="busy" data-test="add-client" @click="addClient">{{ t('forms.peer.addClient') }}</button>
        <button type="button" class="ui-btn" data-test="add-peer" @click="add">{{ t('forms.peer.add') }}</button>
      </div>
      <p :id="helpId" class="peers-hint">{{ t('forms.peer.clientHelp') }}</p>
    </div>
    <p class="peers-error" aria-live="polite">{{ error ?? '' }}</p>
  </section>
</template>

<style scoped>
.peers {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

.peers-title {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.peers-help {
  margin-top: -8px;
  font-size: 0.75rem;
  color: var(--text-muted);
}

.peers-error {
  font-size: 0.78rem;
  color: var(--danger);
}

.peer {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  min-width: 0;
  margin: 0;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

.peer-legend {
  padding: 0 6px;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.peer-actions {
  display: flex;
  justify-content: flex-end;
}

.peers-client {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.peers-label {
  font-size: 0.8rem;
  font-weight: 500;
  color: var(--text-secondary);
}

.peers-hint {
  font-size: 0.75rem;
  color: var(--text-muted);
}

/* The forms' input look (FieldShell's), for a control that is no field of the entry. */
.peers-name {
  flex: 1 1 12rem;
  min-width: 0;
  min-height: 40px;
  padding: 8px 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.82rem;
}

.peers-name[aria-invalid='true'] {
  border-color: var(--danger-border);
}

.peers-add {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

@media (max-width: 768px), (pointer: coarse) {
  .peers-name {
    min-height: 44px;
  }
}

@media (max-width: 480px) {
  .peer {
    padding: 12px;
  }
}
</style>
