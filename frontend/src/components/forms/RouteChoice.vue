<script lang="ts">
import { isObj } from '../../forms/field-shape'
import { chainRules } from '../../forms/exit-rules'
import { ALLOW_ALL, BLOCK_ALL, editableHop, routeThrough, routeThroughChain, routeThroughExit, rulesMode } from '../../forms/route-modes'
import { aheadOf, splitGuard } from '../../forms/guard'
import { isPolicyGroup } from '../../forms/routing-rules'
import type { FieldProblem } from '../../forms/rules'

type Obj = Record<string, unknown>

export { ALLOW_ALL, BLOCK_ALL, editableHop, routeThrough, routeThroughChain, routeThroughExit, rulesMode }
export type DnsMode = 'system' | 'resolver' | 'group' | 'custom'

/**
 * The hop checks for a listener's or TUN's `rules` routed through an exit or a chain (chainRules,
 * each group expanded to its members from every source), at `<fieldKey>.<n>.client_chain` after
 * the rules ahead of the routing.
 */
export function routeProblems(v: unknown, groups: Map<string, Obj>, fieldKey: string): FieldProblem[] {
  const split = splitGuard(v)
  const through = routeThrough(split.rest)
  if (!through) return []
  const path = `${fieldKey}.${aheadOf(split)}.client_chain`
  if (through.mode === 'chain') return chainRules(through.hops, groups, path)
  // An exit is a one-hop chain written as the name itself: its problems sit on the name.
  return chainRules([through.name], groups, path).map((p) => (p.path === `${path}.0` ? { ...p, path } : p))
}

/**
 * How a listener's `dns` reads: no key is shoes' default (the system resolver, or the global
 * default when one is set: validate.rs:315-321 at v0.3.7); `servers: system` the system resolver
 * written out, which a global default doesn't replace; `servers: <dns_group>` that group.
 */
export function dnsMode(v: unknown, groups: string[]): DnsMode {
  if (v === undefined || v === null) return 'system'
  if (!isObj(v)) return 'custom'
  const keys = Object.keys(v)
  const key = keys.find((k) => k === 'servers' || k === 'server')
  const name = key ? v[key] : undefined
  if (keys.length === 1 && name === 'system' && !groups.includes(name)) return 'resolver'
  if (keys.length === 1 && typeof name === 'string' && groups.includes(name)) return 'group'
  return 'custom'
}

/** A `dns` value in a few words: its group's name, `system`, or null for anything else. */
export function dnsName(v: unknown): string | null {
  const name = isObj(v) && Object.keys(v).length === 1 ? (v.servers ?? v.server) : undefined
  return typeof name === 'string' ? name : null
}
</script>

<script setup lang="ts">
// A listener's or TUN's routing (`rules`) or DNS (`dns`) as a choice rather than YAML:
// everything direct (no key, which shoes reads as allow-all-direct), block everything, one
// policy rule group, through an exit or a chain of exits (one match-all rule, spec 27 "Routing a
// listener through exits"), or custom rules in YAML; for DNS, the system resolver (no key), one DNS
// group, or custom YAML. With a global default DNS (spec 28 B4), no key means that default, and
// the system resolver is written out (`servers: system`). In the Global form itself (`global`),
// no key is "no default". A WireGuard listener has no implicit default (validate.rs:1229-1234 at
// v0.3.7), so its direct choice is written as `allow-all-direct`, and it has a second choice, the
// addresses its clients can't reach (forms/guard.ts): a block rule ahead of the routing. Custom
// rules show the whole value, that rule included.
import { getActivePinia } from 'pinia'
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { withGuard, type Guard, type Guarded } from '../../forms/guard'
import type { FieldSpec } from '../../forms/registry'
import type { Schema } from '../../lib/schema-walk'
import ChainEditor from './ChainEditor.vue'
import { pathOf, useForm, useProblems } from './context'
import FieldShell from './FieldShell.vue'
import SchemaField from './SchemaField.vue'
import { useSessionStore } from '../../stores/session'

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
  /** The DNS choice is `global_settings.default_dns` itself: no key is no default. */
  global?: boolean
}>()
const emit = defineEmits<{ update: [unknown] }>()
const { t } = useI18n()
const form = useForm()
// The groups live on the Routing page, when the hub offers it (a form mounted on its own has no session).
const routingPage = getActivePinia() ? useSessionStore().features.includes('forms-routing') : false

// A listener's `rules` names a policy group (`rule_group`); a rule-set group is only a mask
// (rule_set/mod.rs:627-640 at v0.3.7).
const groups = computed(() =>
  props.kind === 'rules' ? [...form.ruleGroups].flatMap(([name, g]) => (isPolicyGroup(g) ? [name] : [])) : [...form.dnsGroups.keys()],
)
/** A listener's `rules` apart from the guard ahead of them; a `dns` value as it is. */
const guarded = computed<Guarded>(() => (props.kind === 'rules' ? splitGuard(props.value) : { guard: 'none', rest: props.value }))
const rest = computed(() => guarded.value.rest)
const detected = computed(() => (props.kind === 'rules' ? rulesMode(rest.value, groups.value) : dnsMode(props.value, groups.value)))
// Custom stays custom while the operator is typing, even when the YAML happens to read as another mode.
const forcedCustom = shallowRef(false)
const mode = computed(() => (forcedCustom.value ? 'custom' : detected.value))
const groupName = computed(() => {
  if (props.kind === 'rules') return typeof rest.value === 'string' ? rest.value : Array.isArray(rest.value) ? String(rest.value[0] ?? '') : ''
  const v = isObj(props.value) ? (props.value.servers ?? props.value.server) : undefined
  return typeof v === 'string' ? v : ''
})

// The system resolver gets its own choice once a global default would take the no-key one.
const inherits = computed(() => props.kind === 'dns' && !props.global && form.defaultDns !== undefined && form.defaultDns !== null)
const MODES = computed<readonly string[]>(() =>
  props.kind === 'rules'
    ? (['direct', 'block', 'group', 'exit', 'chain', 'custom'] as const)
    : inherits.value || detected.value === 'resolver'
      ? (['system', 'resolver', 'group', 'custom'] as const)
      : (['system', 'group', 'custom'] as const),
)
const exits = computed(() => [...form.clientGroups.keys()])
const through = computed(() => (props.kind === 'rules' ? routeThrough(rest.value) : null))
const exitName = computed(() => (through.value?.mode === 'exit' ? through.value.name : ''))
/** The exits to pick from, with the current one even when no source defines it (it is flagged). */
const exitChoices = computed(() => (exitName.value === '' || exits.value.includes(exitName.value) ? exits.value : [...exits.value, exitName.value]))
const hops = computed(() => (through.value?.mode === 'chain' ? through.value.hops : []))
const chainSegments = computed(() => [...props.segments, String(aheadOf(guarded.value)), 'client_chain'])
const disabled = (m: string) => (m === 'group' && !groups.value.length) || ((m === 'exit' || m === 'chain') && !exits.value.length && m !== mode.value)

/** The value with its one rule's chain replaced, keeping the rule's own spelling (`mask`, no action). */
function withChain(chain: unknown): unknown {
  const rule = Array.isArray(rest.value) && isObj(rest.value[0]) ? rest.value[0] : null
  return rule && through.value ? [{ ...rule, client_chain: chain }] : null
}
function label(m: string) {
  if (props.kind === 'dns' && m === 'system') {
    if (props.global) return t('forms.route.dns.noDefault')
    if (inherits.value) {
      const name = dnsName(form.defaultDns)
      return name ? t('forms.route.dns.inheritNamed', { name }) : t('forms.route.dns.inherit')
    }
  }
  return t(`forms.route.${props.kind}.${m}`)
}

/** Writes the routing, behind the guard it has. */
const route = (next: unknown) => emit('update', withGuard(guarded.value.guard, next, guarded.value.resolver))
const setGuard = (guard: Guard) => emit('update', withGuard(guard, rest.value, guarded.value.resolver))
/** The tunnel's own DNS (an imported server's), for a line about it. */
const resolver = computed(() => {
  const rule = mode.value === 'custom' ? undefined : guarded.value.resolver
  const ip = (s: unknown) => String(s).replace(/:53$/, '')
  return rule && { addresses: (rule.masks as string[]).map(ip).join(', '), resolver: ip(rule.override_address) }
})
const GUARDS: Guard[] = ['none', 'local', 'private']
const showGuard = computed(() => props.kind === 'rules' && mode.value !== 'custom' && (!!props.explicit || guarded.value.guard !== 'none'))

// The last custom value, so switching to a preset mode and back loses nothing.
let customMemory: unknown
function pick(next: string) {
  if (next === mode.value) return
  if (mode.value === 'custom') customMemory = props.value
  forcedCustom.value = next === 'custom'
  if (props.kind === 'rules') {
    if (next === 'direct') route(props.explicit ? ALLOW_ALL : undefined)
    else if (next === 'block') route(BLOCK_ALL)
    else if (next === 'group') route(groups.value.length ? [groups.value[0]] : undefined)
    // Exit and chain carry the pick across: an exit is a chain's first hop, and back.
    else if (next === 'exit') {
      const first = hops.value[0]
      route(routeThroughExit(typeof first === 'string' ? first : exits.value[0]))
    } else if (next === 'chain') route(routeThroughChain([exitName.value || exits.value[0]]))
    else if (customMemory !== undefined) emit('update', customMemory)
  } else {
    if (next === 'system') emit('update', undefined)
    else if (next === 'resolver') emit('update', { servers: 'system' })
    else if (next === 'group') emit('update', groups.value.length ? { servers: groups.value[0] } : undefined)
    else if (customMemory !== undefined) emit('update', customMemory)
  }
  // Custom with nothing remembered keeps the value as it is: the YAML block opens with it.
}
function pickGroup(name: string) {
  if (props.kind === 'rules') route([name])
  else emit('update', { servers: name })
}
const setChain = (hops: unknown[]) => route(withChain(hops) ?? routeThroughChain(hops))
const pickExit = (name: string) => route(withChain(name) ?? routeThroughExit(name))

const path = computed(() => pathOf(props.segments))
// In custom mode the YAML field shows the problems; here only otherwise, and in chain mode the
// chain editor shows its hops' own.
const problems = useProblems(() => (mode.value === 'custom' ? [] : path.value), true)
const chainPath = computed(() => pathOf(chainSegments.value))
const shownProblems = () =>
  problems.shown().filter((p) => mode.value !== 'chain' || (p.path !== chainPath.value && !p.path.startsWith(`${chainPath.value}.`)))
const help = computed(() => {
  const noGroups = `forms.route.${props.kind}.${routingPage ? 'noGroupsLinked' : 'noGroups'}`
  if (props.kind === 'dns') {
    if (mode.value === 'group' && !groups.value.length) return t(noGroups)
    if (props.global) return t('forms.help.defaultDns')
    if (inherits.value && mode.value === 'system') return t('forms.route.dns.inheritHelp')
    return t('forms.help.dns')
  }
  if (mode.value === 'group' && !groups.value.length) return t(noGroups)
  if ((mode.value === 'exit' || mode.value === 'chain') && !exits.value.length) return t('forms.route.rules.noExits')
  if (mode.value === 'exit') return t('forms.route.rules.exitHelp')
  if (mode.value === 'chain') return t('forms.route.rules.chainHelp')
  return props.explicit ? t('forms.route.rules.explicitHelp') : t('forms.help.rules')
})
const customSpec = computed<FieldSpec>(() => ({ ...props.spec, labelKey: `forms.route.${props.kind}.yaml`, helpKey: undefined }))
</script>

<template>
  <div class="route" :data-route="kind">
    <FieldShell
      :path="path"
      :label="t(spec.labelKey)"
      :help="help"
      :problems="shownProblems()"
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
            <option v-for="m in MODES" :key="m" :value="m" :disabled="disabled(m)">{{ label(m) }}</option>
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
          <select
            v-if="mode === 'exit'"
            class="form-input"
            :value="exitName"
            :aria-label="t('forms.route.rules.exitLabel')"
            data-route-exit
            @change="pickExit(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="g in exitChoices" :key="g" :value="g">{{ g }}</option>
          </select>
        </div>
      </template>
    </FieldShell>
    <p v-if="routingPage && (mode === 'group' || !groups.length)" class="route-manage">
      <RouterLink :to="{ name: 'routing' }" class="route-manage-link touch-target" data-route-manage>{{ t(`forms.route.${kind}.manage`) }}</RouterLink>
    </p>
    <ChainEditor v-if="mode === 'chain'" :hops="hops" :segments="chainSegments" @update="setChain" />
    <FieldShell v-if="showGuard" :path="`${path}.(guard)`" :label="t('forms.route.guard.label')" :help="t(`forms.route.guard.help.${guarded.guard}`)" :problems="[]" :submitted="false">
      <template #default="{ id, describedby }">
        <select
          :id="id"
          class="form-input"
          :value="guarded.guard"
          :aria-describedby="describedby"
          data-route-guard
          @change="setGuard(($event.target as HTMLSelectElement).value as Guard)"
        >
          <option v-for="g in GUARDS" :key="g" :value="g">{{ t(`forms.route.guard.${g}`) }}</option>
        </select>
      </template>
    </FieldShell>
    <p v-if="resolver" class="route-note" data-route-resolver>{{ t('forms.route.guard.resolver', resolver) }}</p>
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
.route-manage {
  margin: -6px 0 0;
  font-size: 0.8rem;
}

.route-note {
  margin: -6px 0 0;
  color: var(--text-muted);
  font-size: 0.8rem;
}

.route-manage-link {
  color: var(--accent);
  text-decoration: none;
}

.route-manage-link:hover {
  text-decoration: underline;
}

.route {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}
</style>
