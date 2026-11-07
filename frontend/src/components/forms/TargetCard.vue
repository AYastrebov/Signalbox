<script lang="ts">
export type TargetKind = 'tls' | 'reality' | 'shadowtls'
</script>

<script setup lang="ts">
// One TLS, Reality or ShadowTLS target: its server name (the map key, which is what the client
// sends as SNI), its own fields, then the protocol nested inside it. Reality targets also show
// the public key of their private key; ShadowTLS targets nest their handshake. With `fallback`,
// it's the TLS container's default target (`default_tls_target`), which has no server name.
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { siblingsOf, type Obj } from '../../forms/field-shape'
import { REALITY_DOCS, REALITY_TARGET_FIELDS, SHADOWTLS_DOCS, SHADOWTLS_TARGET_FIELDS, TLS_TARGET_FIELDS, showsVision } from '../../forms/registry'
import { expand } from '../../lib/schema-walk'
import { pathOf, useForm, useProblems } from './context'
import FieldGroup from './FieldGroup.vue'
import FieldShell from './FieldShell.vue'
import HandshakeSection from './HandshakeSection.vue'
import ProtocolSection from './ProtocolSection.vue'
import PublicKey, { keyFingerprint } from './PublicKey.vue'

const props = defineProps<{
  kind: TargetKind
  serverName: string
  value: Obj
  /** The other server names in this map, for the duplicate check. */
  taken: string[]
  segments: string[]
  depth: number
  /** The default target: no server name, and its segments end at its own key. */
  fallback?: boolean
}>()
const emit = defineEmits<{ update: [Obj]; rename: [string]; remove: [] }>()
const { t } = useI18n()
const form = useForm()

const KINDS = {
  tls: { fields: TLS_TARGET_FIELDS, schema: 'tlsServerTarget', legend: 'forms.target.tls', docs: undefined, custom: ['protocol'] },
  reality: { fields: REALITY_TARGET_FIELDS, schema: 'realityServerTarget', legend: 'forms.target.reality', docs: REALITY_DOCS, custom: ['protocol'] },
  shadowtls: { fields: SHADOWTLS_TARGET_FIELDS, schema: 'shadowTlsServerTarget', legend: 'forms.target.shadowtls', docs: SHADOWTLS_DOCS, custom: ['protocol', 'handshake'] },
} as const
const meta = computed(() => KINDS[props.kind])
const segments = computed(() => (props.fallback ? props.segments : [...props.segments, props.serverName]))
const fields = computed(() => meta.value.fields)
// Vision only where shoes takes it: VLESS inside (showsVision). A hidden `vision: false` stays
// in the entry, out of Other fields.
const skip = computed(() => (props.kind !== 'shadowtls' && !showsVision(props.value, 'server') ? ['vision'] : []))
const parts = computed(() => expand({ $ref: `#/$defs/${meta.value.schema}` }, siblingsOf(props.value), form.root))
const legend = computed(() => (props.fallback ? t('forms.target.default') : t(meta.value.legend, { name: props.serverName })))
const helpKey = computed(() => (props.kind === 'tls' ? 'forms.target.serverNameHelp' : props.kind === 'reality' ? 'forms.target.serverNameRealityHelp' : 'forms.target.serverNameShadowtlsHelp'))

// The name is applied on change, and only when it's a new, non-empty name.
const name = shallowRef(props.serverName)
watch(
  () => props.serverName,
  (n) => {
    name.value = n
  },
)
const nameProblems = useProblems(() => pathOf(segments.value))
function rename() {
  const next = name.value.trim()
  if (next === props.serverName) {
    nameProblems.report(null)
    return
  }
  if (!next) nameProblems.report({ messageKey: 'forms.target.nameRequired' })
  else if (props.taken.includes(next)) nameProblems.report({ messageKey: 'forms.target.nameTaken', params: { name: next } })
  else {
    nameProblems.report(null)
    emit('rename', next)
  }
}

const primed = shallowRef<{ fingerprint: string; publicKey: string } | null>(null)
function onGenerated(key: string, out: Record<string, string>) {
  if (props.kind === 'reality' && key === 'private_key' && out.private_key && out.public_key) {
    primed.value = { fingerprint: keyFingerprint(out.private_key), publicKey: out.public_key }
  }
}
const privateKey = computed(() => (typeof props.value.private_key === 'string' ? props.value.private_key : ''))
</script>

<template>
  <fieldset class="target" :data-target="fallback ? undefined : serverName" :data-target-default="fallback ? '' : undefined">
    <legend class="target-legend">{{ legend }}</legend>
    <div class="target-head">
      <FieldShell
        v-if="!fallback"
        class="target-name"
        data-target-name
        :path="pathOf(segments)"
        :label="t('forms.target.serverName')"
        :help="t(helpKey)"
        :problems="nameProblems.shown()"
        @touch="nameProblems.touch()"
        :submitted="nameProblems.submitted.value"
      >
        <template #default="{ id, describedby, invalid }">
          <input
            :id="id"
            v-model="name"
            class="form-input"
            type="text"
            :aria-describedby="describedby"
            :aria-invalid="invalid"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            @change="rename"
          />
        </template>
      </FieldShell>
      <div class="target-actions">
        <a v-if="meta.docs" class="ui-btn ui-btn--ghost ui-btn--small" :href="meta.docs" target="_blank" rel="noopener noreferrer">
          {{ t('forms.docs') }}
        </a>
        <button type="button" class="ui-btn ui-btn--danger ui-btn--small" :aria-label="fallback ? t('forms.target.removeDefault') : t('forms.target.removeLabelled', { name: serverName })" @click="emit('remove')">
          {{ t('forms.target.remove') }}
        </button>
      </div>
    </div>
    <FieldGroup
      :value="value"
      :fields="fields"
      :parts="parts"
      :segments="segments"
      :name="`${kind}-target`"
      :custom="[...meta.custom]"
      :skip="skip"
      @update="emit('update', $event)"
      @generated="onGenerated"
    >
      <template #field-handshake="{ fieldKey }">
        <HandshakeSection
          :value="value[fieldKey]"
          :server-name="serverName"
          :segments="[...segments, fieldKey]"
          @update="emit('update', { ...value, [fieldKey]: $event })"
        />
      </template>
      <template #after-private_key>
        <PublicKey v-if="kind === 'reality'" :private-key="privateKey" :primed="primed" />
      </template>
      <template #field-protocol>
        <ProtocolSection
          :value="value.protocol"
          :segments="[...segments, 'protocol']"
          :depth="depth + 1"
          :parent="kind"
          @update="emit('update', { ...value, protocol: $event })"
        />
      </template>
    </FieldGroup>
  </fieldset>
</template>

<style scoped>
.target {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  min-width: 0;
  margin: 0;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

.target-legend {
  padding: 0 6px;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.target-head {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
}

.target-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
}

@media (max-width: 480px) {
  .target {
    padding: 12px;
  }
}
</style>
