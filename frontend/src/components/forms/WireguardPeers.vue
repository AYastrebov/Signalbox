<script setup lang="ts">
// A WireGuard server's `peers`: one card per peer, each with its public key and tunnel
// addresses. "Add peer with new keys" asks the hub for a keypair: the entry keeps only the
// public half, and the private half is shown once, for the operator to put in the client's
// config. A new peer gets the next free address in the interface's IPv4 network.
import { computed, shallowRef, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHubEntries } from '../../composables/useHubEntries'
import { isObj, siblingsOf, type Obj } from '../../forms/field-shape'
import { WG_PEER_FIELDS } from '../../forms/registry'
import { nextPeerAddress } from '../../forms/wireguard'
import { copyText } from '../../lib/clipboard'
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
const { generate } = useHubEntries()

const peers = computed<Obj[]>(() => (Array.isArray(props.value) ? props.value.map((p) => (isObj(p) ? p : {})) : []))
const partsOf = (p: Obj) => expand({ $ref: '#/$defs/wireguardPeer' }, siblingsOf(p), form.root)
const at = (i: number) => [...props.segments, String(i)]
const listProblems = useProblems(() => pathOf(props.segments))

const legend = (p: Obj, i: number) => {
  const ips = Array.isArray(p.allowed_ips) ? p.allowed_ips : []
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
  if (revealed.value?.index === i) revealed.value = null
  emit('update', peers.value.filter((_, j) => j !== i))
}
const fresh = (publicKey: string): Obj => {
  const address = nextPeerAddress(props.interfaceAddresses, peers.value)
  return { public_key: publicKey, allowed_ips: address ? [address] : [] }
}
const add = () => emit('update', [...peers.value, fresh('')])

// The client's private key, shown once under the peer it belongs to.
const revealed = shallowRef<{ index: number; privateKey: string; copied: string } | null>(null)
const busy = shallowRef(false)
const error = shallowRef<string | null>(null)
async function addWithKeys() {
  if (busy.value) return
  busy.value = true
  error.value = null
  try {
    const out = await generate('wireguard-keypair')
    if (!out.private_key || !out.public_key) throw new Error(t('forms.generate.failed'))
    revealed.value = { index: peers.value.length, privateKey: out.private_key, copied: '' }
    emit('update', [...peers.value, fresh(out.public_key)])
  } catch (e) {
    error.value = e instanceof Error && e.message ? e.message : t('forms.generate.failed')
  } finally {
    busy.value = false
  }
}
async function copyPrivate() {
  const r = revealed.value
  if (!r) return
  revealed.value = { ...r, copied: (await copyText(r.privateKey)) ? t('forms.publicKey.copied') : t('forms.publicKey.copyFailed') }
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
      <div v-if="revealed?.index === i" class="peer-secret" data-peer-secret>
        <span class="peer-secret-label">{{ t('forms.peer.clientKey') }}</span>
        <div class="peer-secret-row">
          <code class="peer-secret-value">{{ revealed.privateKey }}</code>
          <button type="button" class="ui-btn ui-btn--small" :aria-label="t('forms.peer.copyClientKey')" @click="copyPrivate">
            {{ t('forms.publicKey.copyShort') }}
          </button>
        </div>
        <p class="peer-secret-help">{{ t('forms.peer.clientKeyHelp') }}</p>
        <p class="peer-secret-help" aria-live="polite">{{ revealed.copied }}</p>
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
    <div class="peers-add">
      <button
        type="button"
        class="ui-btn ui-btn--tinted"
        :aria-disabled="busy"
        :aria-describedby="listProblems.shown().length ? problemId : undefined"
        :data-invalid="listProblems.shown().length ? '' : undefined"
        @click="addWithKeys"
      >
        {{ t('forms.peer.addWithKeys') }}
      </button>
      <button type="button" class="ui-btn" @click="add">{{ t('forms.peer.add') }}</button>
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

.peer-secret {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 10px 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.peer-secret-label {
  font-size: 0.8rem;
  font-weight: 500;
  color: var(--text-secondary);
}

.peer-secret-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.peer-secret-value {
  flex: 1 1 0;
  min-width: 0;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.peer-secret-help {
  font-size: 0.75rem;
  color: var(--text-muted);
}

.peers-add {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

@media (max-width: 480px) {
  .peer {
    padding: 12px;
  }
}
</style>
