<script setup lang="ts">
// One inline client inside an exit (src/config/types/client.rs:304-364 at v0.3.7): its name,
// the server it connects to, the protocol it speaks (a client-side ProtocolSection), and its
// transport and socket settings under "More options". Keys the overlay doesn't know go to the
// card's Other fields, as on a target card. Its problems come from clientGroupRules, which runs
// clientRules on every inline member; this card only shows them.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj, siblingsOf, withKey, type Obj } from '../../forms/field-shape'
import { CLIENT_FIELDS, CLIENT_QUIC_SETTINGS_FIELDS, clientProtocolSpec } from '../../forms/registry'
import { expand } from '../../lib/schema-walk'
import { pathOf, useForm, useProblems } from './context'
import FieldGroup from './FieldGroup.vue'
import FieldShell from './FieldShell.vue'
import ProtocolSection from './ProtocolSection.vue'

const props = defineProps<{
  value: Obj
  segments: string[]
}>()
const emit = defineEmits<{ update: [Obj] }>()
const { t } = useI18n()
const form = useForm()

const parts = computed(() => expand({ $ref: '#/$defs/client' }, siblingsOf(props.value), form.root))
const specOf = (p: unknown) => (isObj(p) && typeof p.type === 'string' ? clientProtocolSpec(p.type) : undefined)
const wireguard = computed(() => specOf(props.value.protocol)?.type === 'wireguard')
// Hysteria2 and TUIC are native QUIC: quic is their default and their only transport
// (client.rs:351-359, quic_client/mod.rs:28-42).
const nativeQuic = computed(() => ['hysteria2', 'tuic'].includes(specOf(props.value.protocol)?.type ?? ''))
const transport = computed(() => (typeof props.value.transport === 'string' ? props.value.transport : undefined))
// QUIC settings show only with transport quic (a native QUIC client's default); otherwise a stray
// block sits in Other fields, where its problem shows.
const quic = computed(() => transport.value === 'quic' || (transport.value === undefined && nativeQuic.value))
// A native QUIC client takes no TCP settings either.
const fields = computed(() => CLIENT_FIELDS.filter((f) => (f.key !== 'quic_settings' || quic.value) && (f.key !== 'tcp_settings' || !nativeQuic.value)))

// WireGuard runs over udp, its default; every other client over tcp (the default) or quic
// (client.rs:347-354, validate.rs:1353-1363). Any other client would read udp as tcp, so it
// isn't offered; an adopted value outside these stays in the picker as it is.
const transports = computed(() => (wireguard.value ? ['udp'] : nativeQuic.value ? ['quic'] : ['tcp', 'quic']))
const transportDefault = computed(() => (wireguard.value ? 'udp' : nativeQuic.value ? 'quic' : 'tcp'))
const transportPath = computed(() => pathOf([...props.segments, 'transport']))
const transportProblems = useProblems(() => transportPath.value)

const quicValue = computed<Obj>(() => (isObj(props.value.quic_settings) ? props.value.quic_settings : {}))
const quicParts = computed(() => expand({ $ref: '#/$defs/clientQuicSettings' }, siblingsOf(quicValue.value), form.root))

// The protocol that finally carries the traffic, through the wrappers, which pass on their
// inner protocol's UDP. SOCKS, HTTP, NaiveProxy, Port forward and Trojan have no UDP in 0.3.7
// (ProtocolSpec.noUdp); Trojan gets it back with H2mux on top
// (src/h2mux/h2mux_client_handler.rs:79).
const noUdp = computed(() => {
  let p: unknown = props.value.protocol
  for (let depth = 0; depth < 16; depth++) {
    const s = specOf(p)
    if (!s || !isObj(p)) return false
    if (s.clientCarries === 'protocol') {
      p = p.protocol
      continue
    }
    return !!s.noUdp && !(s.type === 'trojan' && p.h2mux !== undefined && p.h2mux !== null)
  }
  return false
})

const cardProblems = useProblems(() => pathOf(props.segments))
const set = (key: string, v: unknown) => emit('update', withKey(props.value, key, v))
</script>

<template>
  <div class="client" :data-client="pathOf(segments)">
    <p v-for="(p, i) in cardProblems.shown()" :key="i" class="client-problem" :role="cardProblems.submitted.value ? 'alert' : undefined">
      {{ t(p.messageKey, p.params ?? {}) }}
    </p>
    <p v-if="noUdp" class="client-note" data-note="no-udp">{{ t('forms.client.noUdp') }}</p>
    <FieldGroup
      :value="value"
      :fields="fields"
      :parts="parts"
      :segments="segments"
      name="client"
      :custom="['protocol', 'transport', 'quic_settings']"
      @update="emit('update', $event)"
    >
      <template #field-protocol>
        <ProtocolSection :value="value.protocol" :segments="[...segments, 'protocol']" :depth="0" @update="set('protocol', $event)" />
      </template>
      <template #field-transport="{ fieldKey }">
        <FieldShell
          :path="transportPath"
          :label="t('forms.field.clientTransport')"
          :help="t('forms.help.clientTransport')"
          :problems="transportProblems.shown()"
          :submitted="transportProblems.submitted.value"
          @touch="transportProblems.touch()"
        >
          <template #default="{ id, describedby, invalid }">
            <select
              :id="id"
              class="form-input"
              :value="transport ?? ''"
              :aria-describedby="describedby"
              :aria-invalid="invalid"
              @change="set(fieldKey, ($event.target as HTMLSelectElement).value || undefined)"
            >
              <option value="">{{ t('forms.control.notSetDefault', { value: transportDefault }) }}</option>
              <option v-for="v in transports" :key="v" :value="v">{{ v }}</option>
              <option v-if="transport && !transports.includes(transport)" :value="transport">{{ transport }}</option>
            </select>
          </template>
        </FieldShell>
      </template>
      <template #field-quic_settings="{ fieldKey }">
        <fieldset class="client-section" data-section="quic_settings">
          <legend class="client-section-title">{{ t('forms.field.clientQuicSettings') }}</legend>
          <p class="client-section-help">{{ t('forms.help.clientQuicSettings') }}</p>
          <FieldGroup
            :value="quicValue"
            :fields="CLIENT_QUIC_SETTINGS_FIELDS"
            :parts="quicParts"
            :segments="[...segments, fieldKey]"
            name="client-quic"
            @update="set(fieldKey, $event)"
          />
        </fieldset>
      </template>
    </FieldGroup>
  </div>
</template>

<style scoped>
.client {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

.client-problem {
  font-size: 0.78rem;
  color: var(--danger);
}

.client-note {
  padding: 8px 12px;
  font-size: 0.78rem;
  color: var(--text-secondary);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.client-section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
  margin: 0;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

.client-section-title {
  padding: 0 6px;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.client-section-help {
  font-size: 0.75rem;
  color: var(--text-muted);
}

@media (max-width: 480px) {
  .client-section {
    padding: 12px;
  }
}
</style>
