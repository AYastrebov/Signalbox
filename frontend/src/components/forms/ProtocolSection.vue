<script setup lang="ts">
// A protocol object: the type picker and the body the registry gives that type. Wrappers nest
// as shoes nests them: a `tls` body holds its TLS, Reality and ShadowTLS target maps, a
// `websocket` body its list of targets, an `xhttp` body one protocol, and each of those is
// another ProtocolSection one level down. Inside a wrapper the picker offers only protocols
// that may sit there (ProtocolSpec.wrappers, `parent`), so never TLS itself, WireGuard or a
// QUIC-only protocol. A type the registry has no form for keeps its fields in a YAML block.
//
// The form's side picks the registry half: a client form (an exit's inline client) offers the
// client protocols and their client wrap rules, and every client wrapper carries one inner
// `protocol` (ProtocolSpec.clientCarries).
import { computed, shallowReactive, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj, siblingsOf, withKey, type Obj } from '../../forms/field-shape'
import { clientProtocolSpec, clientProtocolsFor, protocolSpec, protocolsFor, showsVision, type Parent, type ProtocolSpec } from '../../forms/registry'
import { expand, propertiesOf } from '../../lib/schema-walk'
import { pathOf, useForm, useProblems } from './context'
import AmneziaFields from './AmneziaFields.vue'
import FieldGroup from './FieldGroup.vue'
import FieldShell from './FieldShell.vue'
import OtherFields from './OtherFields.vue'
import PublicKey, { keyFingerprint } from './PublicKey.vue'
import SubgroupField from './SubgroupField.vue'
import TargetCard from './TargetCard.vue'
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

const client = form.side === 'client'
const specFor = client ? clientProtocolSpec : protocolSpec
const titleOf = (s: ProtocolSpec) => t(client ? (s.clientTitleKey ?? s.titleKey) : s.titleKey)

const obj = computed<Obj>(() => (isObj(props.value) ? props.value : {}))
const type = computed(() => (typeof obj.value.type === 'string' ? obj.value.type : ''))
const spec = computed(() => (type.value ? specFor(type.value) : undefined))
const choices = computed(() => (client ? clientProtocolsFor(props.parent) : protocolsFor(props.parent)))
const selected = computed(() => spec.value?.type ?? type.value)

const parts = computed(() => expand({ $ref: `#/$defs/${client ? 'clientProtocol' : 'serverProtocol'}` }, siblingsOf(obj.value), form.root))
const fields = computed(() => spec.value?.fields[form.side] ?? [])
// A TLS or Reality client shows Vision only with VLESS inside (showsVision).
const skip = computed(() => (client && (type.value === 'tls' || type.value === 'reality') && !showsVision(obj.value, 'client') ? ['type', 'vision'] : ['type']))

const typePath = computed(() => pathOf([...props.segments, 'type']))
const typeProblems = useProblems(() => [typePath.value, pathOf(props.segments)])

// Each type's last body, so switching away and back within the session loses nothing. In
// memory only: the entry holds just the current type's body.
// Reactive, so a type left behind stays in the picker.
const bodies = shallowReactive(new Map<string, Obj>())
// Types the picker wouldn't offer here (no stage-1 form, or not allowed at this level) stay
// in it for the session while they have a body to come back to, and the type the entry
// opened with stays too, so a stray change is never a one-way trip.
const openedWith = type.value ? (specFor(type.value)?.type ?? type.value) : ''
const extras = computed(() => {
  const offered = new Set(choices.value.map((p) => p.type))
  const out: string[] = []
  for (const k of [openedWith, selected.value, ...bodies.keys()]) if (k && !offered.has(k) && !out.includes(k)) out.push(k)
  return out
})
// Kept in the picker though it isn't offered here: say why, so it doesn't pass for a normal choice.
const extraLabel = (k: string) => {
  const s = specFor(k)
  return s ? t('forms.protocolNotAllowed', { type: titleOf(s) }) : t('forms.protocolYamlOnly', { type: k })
}
function pick(next: string) {
  if (!next || next === selected.value) return
  if (selected.value) bodies.set(selected.value, obj.value)
  // A new type starts from an empty body: the old fields rarely mean the same thing.
  emit('update', bodies.get(next) ?? { type: next })
}

const setKey = (key: string, v: unknown) => emit('update', withKey(obj.value, key, v))

// Fields this section renders itself, by type: the wrappers' nested parts, and WireGuard's peers
// and AmneziaWG values.
const CUSTOM: Record<string, string[]> = {
  tls: ['tls_targets', 'reality_targets', 'shadowtls_targets', 'default_tls_target'],
  websocket: ['targets'],
  xhttp: ['protocol'],
  wireguard: ['peers', 'amnezia'],
}
const custom = computed(() => {
  if (!spec.value) return []
  if (client) return spec.value.clientCarries ? ['protocol'] : spec.value.type === 'wireguard' ? ['amnezia'] : []
  return CUSTOM[spec.value.type] ?? []
})
// The wrapper an inner `protocol` sits in: on the server side only XHTTP has one; on the client
// side each wrapper is its own parent.
const innerParent = computed<Parent>(() => (client && spec.value ? (spec.value.type as Parent) : 'xhttp'))
// shoes only warns when a Reality client has no short_id: it sends the all-zero default
// (src/config/validate.rs:1801-1808 at v0.3.7), so the form says so instead of flagging it.
const noShortId = computed(() => client && spec.value?.type === 'reality' && (typeof obj.value.short_id !== 'string' || obj.value.short_id === ''))

const amneziaSpec = computed(() => fields.value.find((f) => f.key === 'amnezia')!)
const amneziaSchemas = computed(() => propertiesOf(parts.value).get('amnezia') ?? [])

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
            <option v-for="p in choices" :key="p.type" :value="p.type">{{ titleOf(p) }}</option>
            <option v-for="k in extras" :key="k" :value="k">{{ extraLabel(k) }}</option>
          </select>
          <a v-if="spec" class="ui-btn ui-btn--ghost" :href="spec.docs" target="_blank" rel="noopener noreferrer" :aria-label="t('forms.docsFor', { protocol: titleOf(spec) })">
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
      :skip="skip"
      :custom="custom"
      @update="emit('update', $event)"
      @generated="onGenerated"
    >
      <template #after-short_id>
        <p v-if="noShortId" class="protocol-note" data-note="short-id">{{ t('forms.client.realityShortId') }}</p>
      </template>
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
      <template #field-default_tls_target="{ fieldKey }">
        <TargetCard
          v-if="isObj(obj[fieldKey])"
          kind="tls"
          server-name=""
          fallback
          :value="obj[fieldKey] as Obj"
          :taken="[]"
          :segments="[...segments, fieldKey]"
          :depth="depth"
          @update="setKey(fieldKey, $event)"
          @remove="setKey(fieldKey, undefined)"
        />
        <div v-else class="protocol-default" data-default-target>
          <p class="protocol-note">{{ t('forms.target.defaultHelp') }}</p>
          <button type="button" class="ui-btn" data-default-target-add @click="setKey(fieldKey, { protocol: { type: 'vless' } })">{{ t('forms.target.addDefault') }}</button>
        </div>
      </template>
      <template #field-targets="{ fieldKey }">
        <WsTargetsSection :value="obj[fieldKey]" :segments="[...segments, fieldKey]" :depth="depth" @update="setKey(fieldKey, $event)" />
      </template>
      <template #field-protocol>
        <ProtocolSection
          :value="obj.protocol"
          :segments="[...segments, 'protocol']"
          :depth="depth + 1"
          :parent="innerParent"
          @update="setKey('protocol', $event)"
        />
      </template>
      <template #field-amnezia="{ fieldKey }">
        <SubgroupField
          :spec="amneziaSpec"
          :schemas="amneziaSchemas"
          :value="obj[fieldKey]"
          :segments="[...segments, fieldKey]"
          @update="setKey(fieldKey, $event)"
        >
          <template #default="{ value: block, parts: blockParts }">
            <AmneziaFields :value="block" :parts="blockParts" :segments="[...segments, fieldKey]" :server="!client" @update="setKey(fieldKey, $event)" />
          </template>
        </SubgroupField>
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

.protocol-default {
  display: grid;
  gap: 8px;
  justify-items: start;
}

.protocol-note {
  margin-top: -10px;
  font-size: 0.75rem;
  color: var(--text-secondary);
}

.protocol-default .protocol-note {
  margin-top: 0;
}

.protocol--nested {
  padding-left: 12px;
  border-left: 2px solid var(--border);
}
</style>
