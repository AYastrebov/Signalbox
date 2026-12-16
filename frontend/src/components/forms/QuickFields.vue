<script setup lang="ts">
// A listener's short form (specs/35-simpler-flows.md, "The short form"): the name, the port and what
// its preset leaves for the operator to decide, or for one that's already there what they most
// often change. Each field is the full form's own control or
// claims the same problem paths, so EntryForm's rules flag them here as they do there; a problem
// on anything this doesn't show is unclaimed, and EntryForm opens the full form for it.
import { computed, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj, siblingsOf, withKey, type Obj } from '../../forms/field-shape'
import { defaultTlsTarget, realitySite, singleAddress, withPort, withRealitySite } from '../../forms/quick'
import { QUIC_SETTINGS_FIELDS, TLS_TARGET_FIELDS, type FieldSpec, type QuickField } from '../../forms/registry'
import { expand, propertiesOf, type Schema } from '../../lib/schema-walk'
import { pathOf, useForm, useProblems } from './context'
import FieldShell from './FieldShell.vue'
import IdentityChoice from './IdentityChoice.vue'
import RouteChoice from './RouteChoice.vue'
import SchemaField from './SchemaField.vue'
import WireguardPeers from './WireguardPeers.vue'

const props = defineProps<{
  /** The entry. */
  value: Obj
  quick: readonly QuickField[]
  /** The listener's own fields and schema parts, for the name. */
  fields: FieldSpec[]
  parts: Schema[]
  /** Ports other listeners use. */
  usedPorts: number[]
}>()
const emit = defineEmits<{ update: [Obj] }>()
const { t } = useI18n()
const form = useForm()

const has = (f: QuickField) => props.quick.includes(f)
const nameSpec = computed(() => props.fields.find((f) => f.key === 'name')!)
const nameSchemas = computed(() => propertiesOf(props.parts).get('name') ?? [])
const nameRequired = computed(() => props.parts.some((p) => Array.isArray(p.required) && p.required.includes('name')))

// ── Port ──
const at = computed(() => singleAddress(props.value))
const portProblems = useProblems(() => ['address', 'path'], true)
// The rules take any address string, and shoes would refuse this one at the check: say it here.
watchEffect(() => {
  const port = at.value?.port ?? ''
  const ok = /^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535
  portProblems.report(ok ? null : { messageKey: 'forms.problem.rule.port' })
})
const portUsed = computed(() => {
  const port = Number(at.value?.port)
  return at.value?.port && props.usedPorts.includes(port) ? t('forms.address.portUsed', { ports: port }, 1) : undefined
})

// ── The site a Reality listener imitates ──
const site = computed(() => realitySite(props.value) ?? '')
const REALITY = ['protocol', 'reality_targets']
const siteProblems = useProblems(() => (has('reality-site') ? [pathOf(REALITY), pathOf([...REALITY, site.value]), pathOf([...REALITY, site.value, 'dest'])] : []))

// ── The routing ──
const rulesKey = computed(() => (Object.hasOwn(props.value, 'rule') && !Object.hasOwn(props.value, 'rules') ? 'rule' : 'rules'))
const rulesSpec = computed(() => props.fields.find((f) => f.key === 'rules')!)

// ── The certificate ──
const quicSettings = computed<Obj>(() => (isObj(props.value.quic_settings) ? props.value.quic_settings : {}))
const quicParts = computed(() => expand({ $ref: '#/$defs/serverQuicSettings' }, siblingsOf(quicSettings.value), form.root))
const tlsTarget = computed<Obj>(() => defaultTlsTarget(props.value) ?? {})
const tlsParts = computed(() => expand({ $ref: '#/$defs/tlsServerTarget' }, siblingsOf(tlsTarget.value), form.root))
const protocol = computed<Obj>(() => (isObj(props.value.protocol) ? props.value.protocol : {}))
const setProtocol = (key: string, v: unknown) => emit('update', withKey(props.value, 'protocol', withKey(protocol.value, key, v)))
</script>

<template>
  <div class="quick" data-test="quick-fields">
    <SchemaField
      :spec="nameSpec"
      :schemas="nameSchemas"
      :value="value.name"
      :required="nameRequired"
      :segments="['name']"
      :siblings="value"
      @update="emit('update', withKey(value, 'name', $event))"
    />

    <FieldShell
      path="address"
      :label="t('forms.quick.port')"
      :help="t('forms.quick.portHelp')"
      :problems="portProblems.shown()"
      :submitted="portProblems.submitted.value"
      :warning="portUsed"
      @touch="portProblems.touch()"
    >
      <template #default="{ id, describedby, invalid }">
        <input
          :id="id"
          class="form-input quick-port"
          type="text"
          inputmode="numeric"
          autocomplete="off"
          maxlength="5"
          :value="at?.port ?? ''"
          :aria-describedby="describedby"
          :aria-invalid="invalid"
          data-test="quick-port"
          @input="emit('update', withPort(value, ($event.target as HTMLInputElement).value.replace(/\D/g, '')))"
        />
      </template>
    </FieldShell>

    <FieldShell
      v-if="has('reality-site')"
      :path="pathOf(REALITY)"
      :label="t('forms.quick.site')"
      :help="t('forms.quick.siteHelp')"
      :problems="siteProblems.shown()"
      :submitted="siteProblems.submitted.value"
      @touch="siteProblems.touch()"
    >
      <template #default="{ id, describedby, invalid }">
        <input
          :id="id"
          class="form-input"
          type="text"
          inputmode="url"
          autocomplete="off"
          autocapitalize="none"
          spellcheck="false"
          :value="site"
          :aria-describedby="describedby"
          :aria-invalid="invalid"
          data-test="quick-site"
          @input="emit('update', withRealitySite(value, ($event.target as HTMLInputElement).value.trim()))"
        />
      </template>
    </FieldShell>

    <IdentityChoice
      v-if="has('quic-identity')"
      :value="quicSettings"
      :fields="QUIC_SETTINGS_FIELDS"
      :parts="quicParts"
      :segments="['quic_settings']"
      @update="emit('update', withKey(value, 'quic_settings', $event))"
    />
    <IdentityChoice
      v-if="has('tls-identity')"
      :value="tlsTarget"
      :fields="TLS_TARGET_FIELDS"
      :parts="tlsParts"
      :segments="['protocol', 'default_tls_target']"
      @update="setProtocol('default_tls_target', $event)"
    />

    <WireguardPeers
      v-if="has('wireguard-peers')"
      :value="protocol.peers"
      :segments="['protocol', 'peers']"
      :interface-addresses="protocol.addresses"
      @update="setProtocol('peers', $event)"
    />

    <RouteChoice
      v-if="has('routing')"
      kind="rules"
      :spec="rulesSpec"
      :field-key="rulesKey"
      :value="value[rulesKey]"
      :schemas="propertiesOf(parts).get(rulesKey) ?? propertiesOf(parts).get('rules') ?? []"
      :siblings="value"
      :segments="[rulesKey]"
      :explicit="protocol.type === 'wireguard'"
      @update="emit('update', withKey(value, rulesKey, $event))"
    />
  </div>
</template>

<style scoped>
.quick {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
}

.quick-port {
  max-width: 9rem;
}
</style>
