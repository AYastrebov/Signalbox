<script setup lang="ts">
// A protocol object: the type picker and the body the registry gives that type. Wrappers nest
// as shoes nests them: a `tls` body holds its TLS, Reality and ShadowTLS target maps, a
// `websocket` body its list of targets, an `xhttp` body one protocol, and each of those is
// another ProtocolSection one level down. Inside a wrapper the picker offers only protocols
// that may sit there (ProtocolSpec.wrappers, `parent`), so never TLS itself, WireGuard or a
// QUIC-only protocol. A type the registry has no form for keeps its fields in a YAML block.
import { computed, shallowReactive, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj, siblingsOf, withKey, type Obj } from '../../forms/field-shape'
import { protocolSpec, protocolsFor, type Parent } from '../../forms/registry'
import { expand } from '../../lib/schema-walk'
import { pathOf, useForm, useProblems } from './context'
import FieldGroup from './FieldGroup.vue'
import FieldShell from './FieldShell.vue'
import OtherFields from './OtherFields.vue'
import PublicKey, { keyFingerprint } from './PublicKey.vue'
import TargetsSection from './TargetsSection.vue'
import WireguardPeers from './WireguardPeers.vue'
import WsTargetsSection from './WsTargetsSection.vue'

const props = defineProps<{
  value: unknown
  segments: string[]
  /** 0 for the listener's own protocol; each wrapper adds one. */
  depth: number
  /** The wrapper this protocol sits in; none at the top level. */
  parent?: Parent
}>()
const emit = defineEmits<{ update: [Obj] }>()
const { t } = useI18n()
const form = useForm()

const obj = computed<Obj>(() => (isObj(props.value) ? props.value : {}))
const type = computed(() => (typeof obj.value.type === 'string' ? obj.value.type : ''))
const spec = computed(() => (type.value ? protocolSpec(type.value) : undefined))
const choices = computed(() => protocolsFor(props.parent))
const selected = computed(() => spec.value?.type ?? type.value)

const parts = computed(() => expand({ $ref: '#/$defs/serverProtocol' }, siblingsOf(obj.value), form.root))
const fields = computed(() => spec.value?.fields[form.side] ?? [])

const typePath = computed(() => pathOf([...props.segments, 'type']))
const typeProblems = useProblems(() => [typePath.value, pathOf(props.segments)])

// Each type's last body, so switching away and back within the session loses nothing. In
// memory only: the entry holds just the current type's body.
// Reactive, so a type left behind stays in the picker.
const bodies = shallowReactive(new Map<string, Obj>())
// Types the picker wouldn't offer here (no stage-1 form, or not allowed at this level) stay
// in it for the session while they have a body to come back to, and the type the entry
// opened with stays too, so a stray change is never a one-way trip.
const openedWith = type.value ? (protocolSpec(type.value)?.type ?? type.value) : ''
const extras = computed(() => {
  const offered = new Set(choices.value.map((p) => p.type))
  const out: string[] = []
  for (const k of [openedWith, selected.value, ...bodies.keys()]) if (k && !offered.has(k) && !out.includes(k)) out.push(k)
  return out
})
// Kept in the picker though it isn't offered here: say why, so it doesn't pass for a normal choice.
const extraLabel = (k: string) => {
  const s = protocolSpec(k)
  return s ? t('forms.protocolNotAllowed', { type: t(s.titleKey) }) : t('forms.protocolYamlOnly', { type: k })
}
function pick(next: string) {
  if (!next || next === selected.value) return
  if (selected.value) bodies.set(selected.value, obj.value)
  // A new type starts from an empty body: the old fields rarely mean the same thing.
  emit('update', bodies.get(next) ?? { type: next })
}

const setKey = (key: string, v: unknown) => emit('update', withKey(obj.value, key, v))

// Fields this section renders itself, by type: the wrappers' nested parts and WireGuard's peers.
const CUSTOM: Record<string, string[]> = {
  tls: ['tls_targets', 'reality_targets', 'shadowtls_targets'],
  websocket: ['targets'],
  xhttp: ['protocol'],
  wireguard: ['peers'],
}
const custom = computed(() => (spec.value ? (CUSTOM[spec.value.type] ?? []) : []))

// WireGuard: the interface's public key, which every client needs.
const primed = shallowRef<{ fingerprint: string; publicKey: string } | null>(null)
function onGenerated(key: string, out: Record<string, string>) {
  if (spec.value?.type === 'wireguard' && key === 'private_key' && out.private_key && out.public_key) {
    primed.value = { fingerprint: keyFingerprint(out.private_key), publicKey: out.public_key }
  }
}
const privateKey = computed(() => (typeof obj.value.private_key === 'string' ? obj.value.private_key : ''))

const rest = computed(() => {
  const { type: _type, ...other } = obj.value
  return other
})
</script>

<template>
  <section class="protocol" :class="{ 'protocol--nested': depth > 0 }" :data-section="pathOf(segments)">
    <FieldShell
      :path="typePath"
      :label="depth > 0 ? t('forms.protocolInner') : t('forms.field.protocol')"
      :help="spec ? undefined : type ? t('forms.protocolUnsupported', { type }) : undefined"
      :problems="typeProblems.shown()"
      @touch="typeProblems.touch()"
      :submitted="typeProblems.submitted.value"
    >
      <template #default="{ id, describedby, invalid }">
        <div class="form-row protocol-picker">
          <select
            :id="id"
            class="form-input protocol-select"
            :value="selected"
            :aria-describedby="describedby"
            :aria-invalid="invalid"
            @change="pick(($event.target as HTMLSelectElement).value)"
          >
            <option v-if="!selected" value="" disabled>{{ t('forms.protocolPick') }}</option>
            <option v-for="p in choices" :key="p.type" :value="p.type">{{ t(p.titleKey) }}</option>
            <option v-for="k in extras" :key="k" :value="k">{{ extraLabel(k) }}</option>
          </select>
          <a v-if="spec" class="ui-btn ui-btn--ghost" :href="spec.docs" target="_blank" rel="noopener noreferrer" :aria-label="t('forms.docsFor', { protocol: t(spec.titleKey) })">
            {{ t('forms.docs') }}
          </a>
        </div>
      </template>
    </FieldShell>

    <FieldGroup
      v-if="spec"
      :value="obj"
      :fields="fields"
      :parts="parts"
      :segments="segments"
      :name="pathOf(segments)"
      :skip="['type']"
      :custom="custom"
      @update="emit('update', $event)"
      @generated="onGenerated"
    >
      <template #after-private_key>
        <PublicKey v-if="spec.type === 'wireguard'" kind="wireguard" :private-key="privateKey" :primed="primed" />
      </template>
      <template #field-tls_targets="{ fieldKey }">
        <TargetsSection
          kind="tls"
          :value="obj[fieldKey]"
          :segments="[...segments, fieldKey]"
          :depth="depth"
          @update="setKey(fieldKey, $event)"
        />
      </template>
      <template #field-reality_targets="{ fieldKey }">
        <TargetsSection
          kind="reality"
          :value="obj[fieldKey]"
          :segments="[...segments, fieldKey]"
          :depth="depth"
          @update="setKey(fieldKey, $event)"
        />
      </template>
      <template #field-shadowtls_targets="{ fieldKey }">
        <TargetsSection
          kind="shadowtls"
          :value="obj[fieldKey]"
          :segments="[...segments, fieldKey]"
          :depth="depth"
          @update="setKey(fieldKey, $event)"
        />
      </template>
      <template #field-targets="{ fieldKey }">
        <WsTargetsSection :value="obj[fieldKey]" :segments="[...segments, fieldKey]" :depth="depth" @update="setKey(fieldKey, $event)" />
      </template>
      <template #field-protocol>
        <ProtocolSection
          :value="obj.protocol"
          :segments="[...segments, 'protocol']"
          :depth="depth + 1"
          parent="xhttp"
          @update="setKey('protocol', $event)"
        />
      </template>
      <template #field-peers="{ fieldKey }">
        <WireguardPeers :value="obj[fieldKey]" :segments="[...segments, fieldKey]" :interface-addresses="obj.addresses" @update="setKey(fieldKey, $event)" />
      </template>
    </FieldGroup>
    <OtherFields v-else-if="type" :known="{ type }" :other="rest" :owned="['type']" :segments="segments" :name="pathOf(segments)" @update="emit('update', $event)" />
  </section>
</template>

<style scoped>
/* The picker keeps room for its longest name ("TLS, Reality and ShadowTLS"); on a phone the
   docs link wraps below it instead of squeezing the name. */
.form-row.protocol-picker > .form-input.protocol-select {
  flex: 1 1 16rem;
}

.protocol {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  min-width: 0;
}

.protocol--nested {
  padding-left: 12px;
  border-left: 2px solid var(--border);
}
</style>
