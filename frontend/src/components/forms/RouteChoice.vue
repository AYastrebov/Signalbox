<script lang="ts">
type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

export type RulesMode = 'direct' | 'block' | 'group' | 'custom'
export type DnsMode = 'system' | 'group' | 'custom'

/** shoes' built-in rule groups (src/rule_set/mod.rs at v0.3.6). */
export const ALLOW_ALL = 'allow-all-direct'
export const BLOCK_ALL = 'block-all'

/** One name written as `x` or `[x]`, else null. */
function single(v: unknown): string | null {
  if (typeof v === 'string') return v
  if (Array.isArray(v) && v.length === 1 && typeof v[0] === 'string') return v[0]
  return null
}

/** How a listener's `rules` read: no key (or allow-all-direct) is direct; one group name is that group. */
export function rulesMode(v: unknown, groups: string[]): RulesMode {
  if (v === undefined || v === null) return 'direct'
  const name = single(v)
  if (name === ALLOW_ALL) return 'direct'
  if (name === BLOCK_ALL) return 'block'
  if (name !== null && groups.includes(name)) return 'group'
  return 'custom'
}

/** How a listener's `dns` reads: no key is the system resolver; `servers: <dns_group>` is that group. */
export function dnsMode(v: unknown, groups: string[]): DnsMode {
  if (v === undefined || v === null) return 'system'
  if (!isObj(v)) return 'custom'
  const keys = Object.keys(v)
  const key = keys.find((k) => k === 'servers' || k === 'server')
  const name = key ? v[key] : undefined
  if (keys.length === 1 && typeof name === 'string' && groups.includes(name)) return 'group'
  return 'custom'
}
</script>

<script setup lang="ts">
// A listener's or TUN's routing (`rules`) or DNS (`dns`) as a choice rather than YAML:
// everything direct (no key, which shoes reads as allow-all-direct), block everything, one
// policy rule group, or custom rules in YAML; for DNS, the system resolver (no key), one DNS
// group, or custom YAML. A WireGuard listener has no implicit default (validate.rs:1022-1027 at
// v0.3.6), so its direct choice is written as `allow-all-direct`.
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { FieldSpec } from '../../forms/registry'
import type { Schema } from '../../lib/schema-walk'
import { pathOf, useForm, useProblems } from './context'
import FieldShell from './FieldShell.vue'
import SchemaField from './SchemaField.vue'

const props = defineProps<{
  kind: 'rules' | 'dns'
  spec: FieldSpec
  /** The key the value sits under (`rules`, or its alias `rule`). */
  fieldKey: string
  value: unknown
  schemas: Schema[]
  siblings: Obj
  segments: string[]
  /** Direct must be written out (WireGuard). */
  explicit?: boolean
}>()
const emit = defineEmits<{ update: [unknown] }>()
const { t } = useI18n()
const form = useForm()

const groups = computed(() => (props.kind === 'rules' ? form.ruleGroups : form.dnsGroups))
const detected = computed(() => (props.kind === 'rules' ? rulesMode(props.value, groups.value) : dnsMode(props.value, groups.value)))
// Custom stays custom while the operator is typing, even when the YAML happens to read as another mode.
const forcedCustom = shallowRef(false)
const mode = computed(() => (forcedCustom.value ? 'custom' : detected.value))
const groupName = computed(() => {
  if (props.kind === 'rules') return typeof props.value === 'string' ? props.value : Array.isArray(props.value) ? String(props.value[0] ?? '') : ''
  const v = isObj(props.value) ? (props.value.servers ?? props.value.server) : undefined
  return typeof v === 'string' ? v : ''
})

const MODES = computed(() =>
  props.kind === 'rules' ? (['direct', 'block', 'group', 'custom'] as const) : (['system', 'group', 'custom'] as const),
)
const label = (m: string) => t(`forms.route.${props.kind}.${m}`)

// The last custom value, so switching to a preset mode and back loses nothing.
let customMemory: unknown
function pick(next: string) {
  if (next === mode.value) return
  if (mode.value === 'custom') customMemory = props.value
  forcedCustom.value = next === 'custom'
  if (props.kind === 'rules') {
    if (next === 'direct') emit('update', props.explicit ? ALLOW_ALL : undefined)
    else if (next === 'block') emit('update', BLOCK_ALL)
    else if (next === 'group') emit('update', groups.value.length ? [groups.value[0]] : undefined)
    else if (customMemory !== undefined) emit('update', customMemory)
  } else {
    if (next === 'system') emit('update', undefined)
    else if (next === 'group') emit('update', groups.value.length ? { servers: groups.value[0] } : undefined)
    else if (customMemory !== undefined) emit('update', customMemory)
  }
  // Custom with nothing remembered keeps the value as it is: the YAML block opens with it.
}
function pickGroup(name: string) {
  emit('update', props.kind === 'rules' ? [name] : { servers: name })
}

const path = computed(() => pathOf(props.segments))
// In custom mode the YAML field shows the problems; here only otherwise.
const problems = useProblems(() => (mode.value === 'custom' ? [] : path.value), true)
const help = computed(() =>
  props.kind === 'rules'
    ? mode.value === 'group' && !groups.value.length
      ? t('forms.route.rules.noGroups')
      : props.explicit
        ? t('forms.route.rules.explicitHelp')
        : t('forms.help.rules')
    : mode.value === 'group' && !groups.value.length
      ? t('forms.route.dns.noGroups')
      : t('forms.help.dns'),
)
const customSpec = computed<FieldSpec>(() => ({ ...props.spec, labelKey: `forms.route.${props.kind}.yaml`, helpKey: undefined }))
</script>

<template>
  <div class="route" :data-route="kind">
    <FieldShell
      :path="path"
      :label="t(spec.labelKey)"
      :help="help"
      :problems="problems.shown()"
      :submitted="problems.submitted.value"
      @touch="problems.touch()"
    >
      <template #default="{ id, describedby, invalid }">
        <div class="form-row">
          <select
            :id="id"
            class="form-input"
            :value="mode"
            :aria-describedby="describedby"
            :aria-invalid="invalid"
            data-route-mode
            @change="pick(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="m in MODES" :key="m" :value="m" :disabled="m === 'group' && !groups.length">{{ label(m) }}</option>
          </select>
          <select
            v-if="mode === 'group' && groups.length"
            class="form-input"
            :value="groupName"
            :aria-label="t(`forms.route.${kind}.groupLabel`)"
            data-route-group
            @change="pickGroup(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="g in groups" :key="g" :value="g">{{ g }}</option>
          </select>
        </div>
      </template>
    </FieldShell>
    <SchemaField
      v-if="mode === 'custom'"
      :spec="customSpec"
      :schemas="schemas"
      :value="value"
      :required="false"
      :segments="segments"
      :siblings="siblings"
      @update="emit('update', $event)"
    />
  </div>
</template>

<style scoped>
.route {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}
</style>
