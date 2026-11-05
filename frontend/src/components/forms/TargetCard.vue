<script setup lang="ts">
// One TLS or Reality target: its server name (the map key, which is what the client sends as
// SNI), its own fields, then the protocol nested inside it. Reality targets also show the
// public key of their private key.
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { siblingsOf, type Obj } from '../../forms/field-shape'
import { REALITY_DOCS, REALITY_TARGET_FIELDS, TLS_TARGET_FIELDS } from '../../forms/registry'
import { expand } from '../../lib/schema-walk'
import { pathOf, useForm, useProblems } from './context'
import FieldGroup from './FieldGroup.vue'
import FieldShell from './FieldShell.vue'
import ProtocolSection from './ProtocolSection.vue'
import PublicKey, { keyFingerprint } from './PublicKey.vue'

const props = defineProps<{
  kind: 'tls' | 'reality'
  serverName: string
  value: Obj
  /** The other server names in this map, for the duplicate check. */
  taken: string[]
  segments: string[]
  depth: number
}>()
const emit = defineEmits<{ update: [Obj]; rename: [string]; remove: [] }>()
const { t } = useI18n()
const form = useForm()

const segments = computed(() => [...props.segments, props.serverName])
const fields = computed(() => (props.kind === 'reality' ? REALITY_TARGET_FIELDS : TLS_TARGET_FIELDS))
const parts = computed(() => expand({ $ref: `#/$defs/${props.kind === 'reality' ? 'realityServerTarget' : 'tlsServerTarget'}` }, siblingsOf(props.value), form.root))
const legend = computed(() => t(props.kind === 'reality' ? 'forms.target.reality' : 'forms.target.tls', { name: props.serverName }))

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
  <fieldset class="target" :data-target="serverName">
    <legend class="target-legend">{{ legend }}</legend>
    <div class="target-head">
      <FieldShell
        class="target-name"
        data-target-name
        :path="pathOf(segments)"
        :label="t('forms.target.serverName')"
        :help="t(kind === 'reality' ? 'forms.target.serverNameRealityHelp' : 'forms.target.serverNameHelp')"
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
        <a v-if="kind === 'reality'" class="ui-btn ui-btn--ghost ui-btn--small" :href="REALITY_DOCS" target="_blank" rel="noopener noreferrer">
          {{ t('forms.docs') }}
        </a>
        <button type="button" class="ui-btn ui-btn--danger ui-btn--small" :aria-label="t('forms.target.removeLabelled', { name: serverName })" @click="emit('remove')">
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
      :custom="['protocol']"
      @update="emit('update', $event)"
      @generated="onGenerated"
    >
      <template #after-private_key>
        <PublicKey v-if="kind === 'reality'" :private-key="privateKey" :primed="primed" />
      </template>
      <template #field-protocol>
        <ProtocolSection
          :value="value.protocol"
          :segments="[...segments, 'protocol']"
          :depth="depth + 1"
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
