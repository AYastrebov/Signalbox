<script setup lang="ts">
// A DNS group's fake IP (specs/27-protocol-forms.md, "Stage 4", the DNS form; FakeIpConfig,
// src/dns/fake_ip/options.rs:6-63 at v0.3.7): Off (no key; an adopted `false` stays `false`),
// On (`true`, shoes' defaults) or Custom (the options). The values switched away from wait in
// memory, so Custom comes back as the operator left it. The pool checks and the TUN overlap are
// dnsGroupRules' (forms/routing-rules.ts); the ones on the whole value show on the mode.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj, siblingsOf, type Obj } from '../../forms/field-shape'
import { FAKE_IP_FIELDS } from '../../forms/registry'
import { expand } from '../../lib/schema-walk'
import { pathOf, useForm, useProblems } from './context'
import FieldGroup from './FieldGroup.vue'
import FieldShell from './FieldShell.vue'

type Mode = 'off' | 'on' | 'custom'

const props = defineProps<{
  value: unknown
  /** The path to the value (`fake_ip`). */
  segments: string[]
}>()
const emit = defineEmits<{ update: [unknown] }>()
const { t } = useI18n()
const form = useForm()

const modeOf = (v: unknown): Mode => (v === true ? 'on' : isObj(v) ? 'custom' : 'off')
const mode = computed(() => modeOf(props.value))
// shoes' default IPv4 range, written out so Custom opens with something to edit (options.rs:52-63).
const CUSTOM_START: Obj = { ipv4_range: '198.18.0.0/15' }
const openedOff = props.value === false ? false : undefined
let custom: Obj | null = isObj(props.value) ? props.value : null

function pick(next: Mode) {
  if (next === mode.value) return
  if (isObj(props.value)) custom = props.value
  emit('update', next === 'on' ? true : next === 'custom' ? (custom ?? CUSTOM_START) : openedOff)
}

const options = computed<Obj>(() => (isObj(props.value) ? props.value : {}))
const parts = computed(() => expand({ $ref: '#/$defs/fakeIp' }, siblingsOf(options.value), form.root))
const path = computed(() => pathOf(props.segments))
const problems = useProblems(() => path.value)
const help = computed(() => (mode.value === 'off' ? t('forms.help.fakeIp') : t(`forms.fakeIp.${mode.value}Help`)))
</script>

<template>
  <fieldset class="fake-ip" data-section="fake_ip">
    <legend class="fake-ip-title">{{ t('forms.field.fakeIp') }}</legend>
    <FieldShell
      :path="path"
      :label="t('forms.fakeIp.mode')"
      :help="help"
      :problems="problems.shown()"
      :submitted="problems.submitted.value"
      @touch="problems.touch()"
    >
      <template #default="{ id, describedby, invalid }">
        <select
          :id="id"
          class="form-input"
          data-fake-ip
          :value="mode"
          :aria-describedby="describedby"
          :aria-invalid="invalid"
          @change="pick(($event.target as HTMLSelectElement).value as Mode)"
        >
          <option value="off">{{ t('forms.fakeIp.off') }}</option>
          <option value="on">{{ t('forms.fakeIp.on') }}</option>
          <option value="custom">{{ t('forms.fakeIp.custom') }}</option>
        </select>
      </template>
    </FieldShell>
    <FieldGroup
      v-if="mode === 'custom'"
      :value="options"
      :fields="FAKE_IP_FIELDS"
      :parts="parts"
      :segments="segments"
      name="fake_ip"
      @update="emit('update', $event)"
    />
  </fieldset>
</template>

<style scoped>
.fake-ip {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
  margin: 0;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

.fake-ip-title {
  padding: 0 6px;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

@media (max-width: 480px) {
  .fake-ip {
    padding: 12px;
  }
}
</style>
