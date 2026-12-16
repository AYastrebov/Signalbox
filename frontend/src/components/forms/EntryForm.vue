<script setup lang="ts">
// The form for one server, TUN, client group, rule group, rule-set group, DNS group, certificate source, PEM or global settings entry (specs/27-protocol-forms.md,
// "Forms", "Stage 3" and "Stage 4"; a client group is an exit, with side `client`). It edits the entry
// exactly as shoes reads it: `modelValue` in, a new object out on every edit, with keys the
// form doesn't know kept in Other fields. Problems come from the field rules, the JSON Schema
// and the name check, shown inline as the operator types; `submit()` (exposed) marks the form
// submitted, so they're announced, and returns them. Saving and drafts belong to the page.
//
// A listener with a short form (`quick`: a preset's, or `quickFor` one that's already there) opens
// in it, QuickFields, until the operator asks for all settings (`full`) or a problem sits on a
// field the short form doesn't show (specs/35-simpler-flows.md). Both forms edit the same entry,
// and the short one names the settings of an existing listener that it doesn't show.
//
// Remount it (`:key`) for each entry the page opens: the problems the entry opened with and
// the session memories (what a protocol switch added, each type's last body, each address
// mode's last value) belong to one instance. Pass `fresh` for a new entry, so its blank
// required fields wait to be touched instead of opening in red.
//
// Import only from lazy code: this pulls in validate.ts, and with it the entry validator.
import { computed, nextTick, shallowRef, watch, watchPostEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj, siblingsOf, withKey, type Obj } from '../../forms/field-shape'
import { readHosts } from '../../forms/hosts'
import { besides, quickFits } from '../../forms/quick'
import { settingKey, settingNames } from '../../forms/change-summary'
import { clientGroupRules, nameRules, takenNameRules } from '../../forms/exit-rules'
import { acmeRules, certSourceRules, pemRules } from '../../forms/certificate-rules'
import { globalSettingsRules } from '../../forms/global-rules'
import { dnsGroupRules, dnsGroupWarnings, isFileItem, isRuleItem, listenerRuleGroupRules, ruleGroupRules, ruleGroupWarnings, ruleSourceGroupRules } from '../../forms/routing-rules'
import type { HubDirs } from '../../types/hub'
import {
  CLIENT_GROUP_FIELDS,
  DNS_GROUP_FIELDS,
  GROUP_TYPE_KEYS,
  groupPrefill,
  LISTENER_FIELDS,
  protocolSpec,
  QUIC_SETTINGS_FIELDS,
  RULE_GROUP_FIELDS,
  RULE_SOURCE_GROUP_FIELDS,
  TUN_DOCS,
  TUN_FIELDS,
  type QuickField,
  type Side,
} from '../../forms/registry'
import { effectiveTransport, fieldRules, tunRules, withSchema, type FieldProblem } from '../../forms/rules'
import { validateEntry } from '../../forms/validate'
import { ENTRY_DEFS, type EntryKind } from '../../forms/entry-kinds'
import { memberExplicitName, readMembers } from '../../forms/group-members'
import { expand, propertiesOf, type Schema } from '../../lib/schema-walk'
import AddressField from './AddressField.vue'
import CertificateSourceForm from './CertificateSourceForm.vue'
import DnsServersSection from './DnsServersSection.vue'
import FakeIpSection from './FakeIpSection.vue'
import HostsSection from './HostsSection.vue'
import { problemId, provideForm, unclaimed, useProblems } from './context'
import QuickFields from './QuickFields.vue'
import FieldGroup from './FieldGroup.vue'
import FieldShell from './FieldShell.vue'
import LimitsForm from './LimitsForm.vue'
import MembersSection from './MembersSection.vue'
import PemForm from './PemForm.vue'
import ProtocolSection from './ProtocolSection.vue'
import RouteChoice, { routeProblems } from './RouteChoice.vue'
import RulesSection from './RulesSection.vue'
import RuleSourcesSection from './RuleSourcesSection.vue'
import SchemaField from './SchemaField.vue'
import ViewYaml from './ViewYaml.vue'
import type { PemHolds } from '../certificates/certificate-info'

const props = defineProps<{
  modelValue: Record<string, unknown>
  schema: object
  side: Side
  /**
   * Names other entries hold in this entry's namespace (not this entry's own): controller names,
   * inline clients' included, for a server, TUN or client group; for a rule group, DNS group,
   * certificate source or PEM, the other entries' names of that kind (names.rs `namespace`).
   */
  existingNames: string[]
  /** Ports other listeners use, in any source (not this entry's own). */
  usedPorts: number[]
  /** A new entry: no problem counts as one it came with. */
  fresh?: boolean
  /** Every rule group and rule-set group by name (one namespace), from every source, this one's previous version excluded. */
  ruleGroups?: Map<string, Obj>
  /** Every DNS group by name, from every source, this one's previous version excluded. */
  dnsGroups?: Map<string, Obj>
  /** A listener (the default), a TUN device, a client group (an exit, with side `client`), a rule group, a rule-set group, a DNS group, a certificate source, a PEM or the global settings. */
  kind?: EntryKind
  /** Every client group by name, from every source, this one's previous version excluded. */
  clientGroups?: Map<string, Obj>
  /** Every TUN entry, from every source, by row. */
  tuns?: Map<string, Obj>
  /** The hub's dirs (`/status`), where relative paths resolve. */
  dirs?: HubDirs | null
  /** Every certificate source by name, from every source, this one's previous version excluded: what an identity can name. */
  certificateSources?: Map<string, Obj>
  /** Every PEM entry's name, from every source (this one's previous name excluded). */
  pems?: string[]
  /** What each of them holds (`certificate-info.ts` `pemHolds`). */
  pemHolds?: Map<string, PemHolds>
  /** Every server entry, from every source: an ACME source is checked against their addresses and targets. */
  servers?: Obj[]
  /** `global_settings.default_dns` from any source: what a listener or TUN without `dns` inherits (spec 28 B4). */
  defaultDns?: unknown
  /** `global_settings.rule_cache_dir` from any source, null when none is set: a remote rule-set source needs one (spec 28 B11). */
  ruleCacheDir?: string | null
  /** A listener shared with users (spec 31): it needs no clients of its own. */
  shared?: boolean
  /** What the listener's short form asks beyond the name and the port (spec 35); none has no short form. */
  quick?: readonly QuickField[] | null
}>()
/** Every field rather than the short form. The page holds it, so a remount keeps the operator's choice. */
const full = defineModel<boolean>('full', { default: false })
const emit = defineEmits<{ 'update:modelValue': [Record<string, unknown>]; problems: [FieldProblem[]] }>()
const { t, te } = useI18n()

const root = props.schema as Schema
const ctx = provideForm(root, props.side, {
  ruleGroups: props.ruleGroups,
  dnsGroups: props.dnsGroups,
  clientGroups: props.clientGroups,
  tuns: props.tuns,
  dirs: props.dirs,
  defaultDns: props.defaultDns,
  ruleCacheDir: props.ruleCacheDir,
  certificateSources: props.certificateSources,
  pems: props.pems,
  pemHolds: props.pemHolds,
  servers: props.servers,
})
const formEl = shallowRef<HTMLFormElement | null>(null)

const entry = computed<Obj>(() => props.modelValue)
const typeOf = (e: Obj) => (isObj(e.protocol) && typeof e.protocol.type === 'string' ? e.protocol.type : '')
const forced = computed(() => protocolSpec(typeOf(entry.value))?.transport)
const quic = computed(() => effectiveTransport(entry.value) === 'quic')
// QUIC settings show only for a QUIC listener; otherwise a stray block sits in Other fields,
// where the operator can see the problem and remove it.
const tun = computed(() => props.kind === 'tun')
const group = computed(() => props.kind === 'client_group')
const ruleGroup = computed(() => props.kind === 'rule_group')
const sourceGroup = computed(() => props.kind === 'rule_source_group')
const dnsGroup = computed(() => props.kind === 'dns_group')
const certSource = computed(() => props.kind === 'certificate_source')
const pem = computed(() => props.kind === 'pem')
const limits = computed(() => props.kind === 'global_settings')
/** The entry still has the shape the short form reads: the full form may have changed it. */
const canQuick = computed(() => !!props.quick && (props.kind ?? 'server') === 'server' && quickFits(entry.value, props.quick))
const quickOn = computed(() => canQuick.value && !full.value)
/** How many settings the short form names beside its own. */
const BESIDES_MAX = 5
const fieldLabel = (key: string) => (te(settingKey(key)) ? t(settingKey(key)) : null)
/** What else the entry sets: a new one's keys were just made, one that's already there may hold anything. */
const quickNote = computed(() => {
  if (!quickOn.value) return ''
  if (props.fresh) return t('forms.quick.allNote')
  const names = settingNames(besides(entry.value, props.quick!), fieldLabel)
  if (!names.length) return ''
  const list = names.slice(0, BESIDES_MAX).join(', ')
  return names.length > BESIDES_MAX ? t('forms.quick.besidesMore', { list, n: names.length - BESIDES_MAX }) : t('forms.quick.besides', { list })
})
const groupType = computed(() => (typeof entry.value.type === 'string' ? entry.value.type : 'round-robin'))
// A group shows its own type's fields; another type's sit in Other fields, where their problem shows.
const groupFields = computed(() => {
  const refused = new Set(Object.entries(GROUP_TYPE_KEYS).flatMap(([k, keys]) => (k === groupType.value ? [] : keys)))
  return CLIENT_GROUP_FIELDS.filter((f) => !refused.has(f.key))
})
const fields = computed(() =>
  dnsGroup.value ? DNS_GROUP_FIELDS : ruleGroup.value ? RULE_GROUP_FIELDS : sourceGroup.value ? RULE_SOURCE_GROUP_FIELDS : group.value ? groupFields.value : tun.value ? TUN_FIELDS : quic.value ? LISTENER_FIELDS : LISTENER_FIELDS.filter((f) => f.key !== 'quic_settings'),
)
const parts = computed(() => expand({ $ref: `#/$defs/${ENTRY_DEFS[props.kind ?? 'server']}` }, siblingsOf(entry.value), root))
const specOf = (key: string) => fields.value.find((f) => f.key === key)!
const schemasOf = (key: string) => propertiesOf(parts.value).get(key) ?? []
const quicValue = computed<Obj>(() => (isObj(entry.value.quic_settings) ? entry.value.quic_settings : {}))
const quicParts = computed(() => expand({ $ref: '#/$defs/serverQuicSettings' }, siblingsOf(quicValue.value), root))

const routing = () => ({ ruleGroups: ctx.ruleGroups, dnsGroups: ctx.dnsGroups, clientGroups: ctx.clientGroups, tuns: ctx.tuns, configDir: ctx.dirs?.config, ruleCacheDir: ctx.ruleCacheDir })
const problems = computed<FieldProblem[]>(() => {
  const e = entry.value
  // A rule group's, rule-set group's, DNS group's, certificate source's or PEM's name isn't a
  // controller name: it only has to differ from the other entries of its namespace (rule groups
  // and rule-set groups share one, rule_set/mod.rs:603-626 at v0.3.7; certificates/mod.rs:571-583,
  // and the hub's name check).
  const taken = (key: string) => takenNameRules(e, key, props.existingNames)
  if (ruleGroup.value) return dedupe([...withSchema([...ruleGroupRules(e, routing()), ...taken('rule_group')], validateEntry(e, 'rule_group')), ...ctx.locals.values()])
  if (sourceGroup.value) return dedupe([...withSchema([...ruleSourceGroupRules(e, routing()), ...taken('rule_source_group')], validateEntry(e, 'rule_source_group')), ...ctx.locals.values()])
  if (dnsGroup.value) return dedupe([...withSchema([...dnsGroupRules(e, routing()), ...taken('dns_group')], validateEntry(e, 'dns_group')), ...ctx.locals.values()])
  if (certSource.value) {
    const certs = { sources: ctx.certificateSources ?? new Map(), servers: ctx.servers, pems: ctx.pems, configDir: ctx.dirs?.config }
    return dedupe([...withSchema([...certSourceRules(e, certs), ...taken('certificate_source'), ...acmeRules(e, certs)], validateEntry(e, 'certificate_source')), ...ctx.locals.values()])
  }
  if (pem.value) return dedupe([...withSchema([...pemRules(e), ...taken('pem')], validateEntry(e, 'pem')), ...ctx.locals.values()])
  if (limits.value) return dedupe([...withSchema(globalSettingsRules(e, { dnsGroups: ctx.dnsGroups, tuns: ctx.tuns }), validateEntry(e, 'global_settings')), ...ctx.locals.values()])
  const names = nameRules(e, group.value, props.existingNames)
  // clientGroupRules runs clientRules on every inline member itself.
  // A listener or TUN routed through an exit or a chain gets the hop checks, groups expanded.
  const rulesKey = 'rules' in e ? 'rules' : 'rule'
  // The rule groups it names, when the page passed them (every source's): unknown or a rule-set group.
  const named = group.value || !props.ruleGroups ? [] : listenerRuleGroupRules(e, ctx.ruleGroups)
  const route = group.value ? [] : [...routeProblems(e[rulesKey], ctx.clientGroups, rulesKey), ...named]
  // On a path a field rule flags, the rule's message is the one shown (withSchema).
  const rules = group.value
    ? withSchema([...clientGroupRules(e, ctx.clientGroups, props.existingNames), ...names], validateEntry(e, 'client_group'))
    : tun.value
      ? withSchema([...tunRules(e), ...route, ...names], validateEntry(e, 'tun'))
      : withSchema([...fieldRules(e, { sources: ctx.certificateSources ?? undefined, shared: props.shared }), ...route, ...names], validateEntry(e))
  return dedupe([...rules, ...ctx.locals.values()])
})
function dedupe(list: FieldProblem[]): FieldProblem[] {
  const seen = new Set<string>()
  return list.filter((p) => {
    const id = problemId(p)
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}
// What shoes only warns about: shown beside the field, never among the problems a save checks.
watch(
  entry,
  (e) => {
    ctx.warnings.value = ruleGroup.value ? ruleGroupWarnings(e) : dnsGroup.value ? dnsGroupWarnings(e) : []
  },
  { immediate: true },
)
let opened = false
watch(
  problems,
  (p) => {
    if (!opened) {
      opened = true
      if (!props.fresh) for (const x of p) ctx.initial.add(problemId(x))
    }
    ctx.problems.value = p
    emit('problems', p)
  },
  { immediate: true },
)
// The short form never hides a problem: one that no field of it shows opens the full form,
// where its field flags it. After the render, so the short form's fields have claimed theirs.
watchPostEffect(() => {
  if (quickOn.value && unclaimed(ctx).length) full.value = true
})
/** Switches between the two forms; focus follows to the button that switches back, once it's there. */
let asked = false
function showAll(all: boolean) {
  asked = true
  full.value = all
}
watch(
  quickOn,
  () => {
    // Only when the operator asked: a form that opened itself in full leaves focus where it is.
    if (asked) formEl.value?.querySelector<HTMLElement>('[data-form-switch]')?.focus()
    asked = false
  },
  { flush: 'post' },
)
// Problems no field shows: listed at the bottom, once submitted or when the entry came with them.
const others = computed(() => unclaimed(ctx).filter((p) => ctx.submitted.value || ctx.initial.has(problemId(p))))

/** Every write goes through here. Hysteria2 and TUIC always carry `transport: quic` (shoes 0.3.7 requires it). */
function update(next: Obj) {
  if (group.value) {
    emit('update:modelValue', onGroupType(next))
    return
  }
  const f = protocolSpec(typeOf(next))?.transport
  emit('update:modelValue', f && next.transport !== f ? withKey(next, 'transport', f) : next)
}

// What a protocol switch added to the listener (a forced transport, empty QUIC settings), so
// switching away takes back only that. Whatever the entry already had stays, and the field
// rules flag it if it no longer fits. Session memory only, never written to the entry.
const ABSENT = Symbol('absent')
let transportBefore: unknown = null
let addedQuic = false
let quicMemory: Obj | null = null

function onProtocol(p: Obj) {
  const before = protocolSpec(typeOf(entry.value))?.transport
  let next = withKey(entry.value, 'protocol', p)
  const after = protocolSpec(typeOf(next))?.transport
  if (before !== after) {
    if (before && transportBefore !== null && next.transport === before) {
      next = withKey(next, 'transport', transportBefore === ABSENT ? undefined : transportBefore)
      transportBefore = null
    }
    if (before === 'quic' && after !== 'quic' && addedQuic) {
      // Kept in memory, so switching back to a QUIC protocol brings the operator's edits back.
      quicMemory = isObj(next.quic_settings) ? next.quic_settings : null
      next = withKey(next, 'quic_settings', undefined)
      addedQuic = false
    }
    if (after && next.transport !== after && transportBefore === null) {
      transportBefore = Object.hasOwn(next, 'transport') ? next.transport : ABSENT
    }
    if (after === 'quic' && !isObj(next.quic_settings)) {
      next = withKey(next, 'quic_settings', quicMemory ?? {})
      addedQuic = true
    }
  }
  update(next)
}

// A group type switch keeps the members and drops the keys the new type refuses
// (groups.rs:205-219 at v0.3.7), holding them in session memory so switching back restores them; a type
// that needs a key it doesn't have yet gets its starting value (groupPrefill).
const groupMemory = new Map<string, unknown>()
const typeKeyOf = (e: Obj) => (typeof e.type === 'string' ? e.type : 'round-robin')
function onGroupType(next: Obj): Obj {
  const before = typeKeyOf(entry.value)
  const after = typeKeyOf(next)
  if (before === after) return next
  const allowed = new Set(GROUP_TYPE_KEYS[after] ?? [])
  let out = next
  for (const key of Object.values(GROUP_TYPE_KEYS).flat()) {
    if (allowed.has(key) || !Object.hasOwn(out, key)) continue
    groupMemory.set(key, out[key])
    out = withKey(out, key, undefined)
  }
  const prefill = groupPrefill(after)
  for (const key of allowed) {
    if (Object.hasOwn(out, key)) continue
    if (groupMemory.has(key)) out = withKey(out, key, groupMemory.get(key))
    else if (Object.hasOwn(prefill, key)) out = withKey(out, key, prefill[key])
  }
  return out
}

// A selector's `default`: one of its members' names (a group's, a named client's or a named
// chain's, through the wrapper); unset, the first member is picked (src/control/selection.rs at v0.3.7).
const memberNames = computed(() => {
  const out: string[] = []
  for (const m of readMembers(entry.value)) {
    const n = memberExplicitName(m)
    if (n && !out.includes(n)) out.push(n)
  }
  return out
})
const defaultValue = computed(() => (typeof entry.value.default === 'string' ? entry.value.default : ''))
const defaultChoices = computed(() => (defaultValue.value && !memberNames.value.includes(defaultValue.value) ? [...memberNames.value, defaultValue.value] : memberNames.value))
// Claimed only while the field shows; a stray `default` sits in Other fields, which claims it.
const defaultProblems = useProblems(() => (group.value && groupType.value === 'selector' ? 'default' : []))

function onAddress(key: string, v: { address: string | string[] | undefined; path: string | undefined }) {
  update(withKey(withKey(entry.value, key, v.address), 'path', v.path))
}

// A rule group holds rules, a rule-set group files (shoes 0.3.7, groups.rs:458-542): the kind
// is the entry's, never switched in the form. A group whose items the cards can't show (a bare
// string or a flat source in a rule group; an expression or a remote source in a rule-set group)
// opens its items as YAML, decided once when the form opens so typing never swaps the editor.
function itemsOf(e: Obj): unknown[] {
  const key = Object.hasOwn(e, 'rule') && !Object.hasOwn(e, 'rules') ? 'rule' : 'rules'
  const v = e[key]
  return Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]
}
const openedItems = itemsOf(props.modelValue)
const itemsAsYaml =
  (props.kind === 'rule_group' && !openedItems.every(isRuleItem)) || (props.kind === 'rule_source_group' && !openedItems.every(isFileItem))
// Hosts the cards can't show (not a map of IPs) stay a YAML field, unchanged.
const dnsCustom = computed(() => (readHosts(entry.value.hosts) ? ['dns_servers', 'fake_ip', 'hosts'] : ['dns_servers', 'fake_ip']))
const dnsGroupName = computed(() => (typeof entry.value.dns_group === 'string' ? entry.value.dns_group : ''))
const rulesSpec = computed(() => ({ ...specOf('rules'), labelKey: 'forms.route.rules.yaml', helpKey: sourceGroup.value ? 'forms.help.sourceGroupRules' : 'forms.help.ruleGroupRules' }))

/** Marks the form submitted (problems are announced from now on), opens and focuses the first problem, and returns them all. */
function submit(): FieldProblem[] {
  ctx.submitted.value = true
  void nextTick(() => {
    // A list's own problem has no field: the button that mends it stands in (`data-invalid`).
    const el = formEl.value?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid]')
    if (!el) return
    for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true
    el.focus()
  })
  return problems.value
}
defineExpose({ submit })
</script>

<template>
  <form ref="formEl" class="entry-form entry-form--single" novalidate @submit.prevent>
    <p v-if="tun" class="entry-docs">
      {{ t('forms.tun.intro') }}
      <a class="entry-docs-link touch-target" :href="TUN_DOCS" target="_blank" rel="noopener noreferrer">{{ t('forms.tun.docs') }}</a>
    </p>
    <CertificateSourceForm v-if="certSource" :value="entry" :parts="parts" :fresh="!!fresh" @update="update" />
    <PemForm v-else-if="pem" :value="entry" :parts="parts" @update="update" />
    <LimitsForm v-else-if="limits" :value="entry" :parts="parts" @update="update" />
    <FieldGroup v-else-if="dnsGroup" :value="entry" :fields="fields" :parts="parts" :segments="[]" name="root" :custom="dnsCustom" @update="update">
      <template #field-dns_servers="{ fieldKey }">
        <DnsServersSection :value="entry[fieldKey]" :segments="[fieldKey]" :own="dnsGroupName" @update="update(withKey(entry, fieldKey, $event))" />
      </template>
      <template #field-hosts>
        <HostsSection :value="entry.hosts" :segments="['hosts']" @update="update(withKey(entry, 'hosts', $event))" />
      </template>
      <template #field-fake_ip>
        <FakeIpSection :value="entry.fake_ip" :segments="['fake_ip']" @update="update(withKey(entry, 'fake_ip', $event))" />
      </template>
    </FieldGroup>
    <FieldGroup v-else-if="ruleGroup || sourceGroup" :value="entry" :fields="fields" :parts="parts" :segments="[]" name="root" :custom="['rules']" @update="update">
      <template #field-rules="{ fieldKey }">
        <SchemaField
          v-if="itemsAsYaml"
          :spec="rulesSpec"
          :schemas="schemasOf(fieldKey)"
          :value="entry[fieldKey]"
          :required="true"
          :segments="[fieldKey]"
          :siblings="entry"
          @update="update(withKey(entry, fieldKey, $event))"
        />
        <RulesSection v-else-if="ruleGroup" :value="entry[fieldKey]" :segments="[fieldKey]" @update="update(withKey(entry, fieldKey, $event))" />
        <RuleSourcesSection v-else :value="entry[fieldKey]" :segments="[fieldKey]" @update="update(withKey(entry, fieldKey, $event))" />
      </template>
    </FieldGroup>
    <FieldGroup
      v-else-if="group"
      :value="entry"
      :fields="fields"
      :parts="parts"
      :segments="[]"
      name="root"
      :custom="['client_chains', 'default']"
      @update="update"
    >
      <template #field-client_chains="{ fieldKey }">
        <MembersSection :value="entry[fieldKey]" :segments="[fieldKey]" :selector="groupType === 'selector'" @update="update(withKey(entry, fieldKey, $event))" />
      </template>
      <template #field-default>
        <FieldShell
          path="default"
          :label="t('forms.field.groupDefault')"
          :help="t('forms.help.groupDefault')"
          :problems="defaultProblems.shown()"
          :submitted="defaultProblems.submitted.value"
          @touch="defaultProblems.touch()"
        >
          <template #default="{ id, describedby, invalid }">
            <select
              :id="id"
              class="form-input"
              :value="defaultValue"
              :aria-describedby="describedby"
              :aria-invalid="invalid"
              @change="update(withKey(entry, 'default', ($event.target as HTMLSelectElement).value || undefined))"
            >
              <option value="">{{ t('forms.member.defaultFirst') }}</option>
              <option v-for="n in defaultChoices" :key="n" :value="n">{{ n }}</option>
            </select>
          </template>
        </FieldShell>
      </template>
    </FieldGroup>
    <template v-else-if="quickOn">
      <QuickFields :value="entry" :quick="quick!" :fields="fields" :parts="parts" :used-ports="usedPorts" @update="update" />
      <div class="entry-switch">
        <button type="button" class="ui-btn ui-btn--small" data-form-switch data-test="form-all" @click="showAll(true)">{{ t('forms.quick.all') }}</button>
        <span v-if="quickNote" class="entry-switch-note" data-test="form-besides">{{ quickNote }}</span>
      </div>
    </template>
    <template v-else>
      <div v-if="canQuick" class="entry-switch">
        <button type="button" class="ui-btn ui-btn--small" data-form-switch data-test="form-fewer" @click="showAll(false)">{{ t('forms.quick.fewer') }}</button>
      </div>
    <FieldGroup
      :value="entry"
      :fields="fields"
      :parts="parts"
      :segments="[]"
      name="root"
      :custom="tun ? ['rules', 'dns'] : ['address', 'protocol', 'quic_settings', 'rules', 'dns']"
      :skip="tun ? [] : ['path']"
      :locked="forced ? ['transport'] : []"
      @update="update"
    >
      <template #field-address="{ fieldKey }">
        <AddressField :address-key="fieldKey" :address="entry[fieldKey]" :path="entry.path" :used-ports="usedPorts" @update="onAddress(fieldKey, $event)" />
      </template>
      <template #field-protocol>
        <ProtocolSection :value="entry.protocol" :segments="['protocol']" :depth="0" @update="onProtocol" />
      </template>
      <template v-for="k in (['rules', 'dns'] as const)" :key="k" #[`field-${k}`]="{ fieldKey }">
        <RouteChoice
          :kind="k"
          :spec="specOf(k)"
          :field-key="fieldKey"
          :value="entry[fieldKey]"
          :schemas="schemasOf(fieldKey)"
          :siblings="entry"
          :segments="[fieldKey]"
          :explicit="k === 'rules' && typeOf(entry) === 'wireguard'"
          @update="update(withKey(entry, fieldKey, $event))"
        />
      </template>
      <template #field-quic_settings>
        <fieldset class="entry-section" data-section="quic_settings">
          <legend class="entry-section-title">{{ t('forms.field.quicSettings') }}</legend>
          <p class="entry-section-help">{{ t('forms.help.quicSettings') }}</p>
          <FieldGroup
            :value="quicValue"
            :fields="QUIC_SETTINGS_FIELDS"
            :parts="quicParts"
            :segments="['quic_settings']"
            name="quic_settings"
            @update="update(withKey(entry, 'quic_settings', $event))"
          />
        </fieldset>
      </template>
    </FieldGroup>
    </template>

    <div v-if="others.length" class="entry-problems">
      <h3 class="entry-problems-title">{{ t('forms.otherProblems') }}</h3>
      <ul class="entry-problems-list">
        <li v-for="(p, i) in others" :key="i" :role="ctx.submitted.value ? 'alert' : undefined">
          <code class="entry-problems-path">{{ p.path }}</code> {{ t(p.messageKey, p.params ?? {}) }}
        </li>
      </ul>
    </div>

    <ViewYaml v-if="!quickOn" :entry="entry" :root="root" :kind="kind" />
  </form>
</template>

<style scoped>
.entry-docs {
  font-size: 0.82rem;
  color: var(--text-secondary);
}

.entry-docs-link {
  color: var(--accent);
}

/* One column at every width: fields stack, nothing sets a fixed width (375 px phones). */
.entry-switch {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.entry-switch-note {
  flex: 1 1 12rem;
  min-width: 0;
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.entry-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  min-width: 0;
  max-width: 44rem;
}

.entry-section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
  margin: 0;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

.entry-section-title {
  padding: 0 6px;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.entry-section-help {
  font-size: 0.75rem;
  color: var(--text-muted);
}

.entry-problems {
  padding: 12px 16px;
  background: var(--danger-tint);
  border: 1px solid var(--danger-border);
  border-radius: var(--radius-sm);
}

.entry-problems-title {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--danger);
}

.entry-problems-list {
  margin: 8px 0 0;
  padding-left: 1.1rem;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 0.78rem;
  color: var(--danger);
  overflow-wrap: anywhere;
}

.entry-problems-path {
  font-family: var(--font-mono);
}

@media (max-width: 480px) {
  .entry-section {
    padding: 12px;
  }
}
</style>
