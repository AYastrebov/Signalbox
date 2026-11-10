<script setup lang="ts">
// One rule of a policy group (specs/27-protocol-forms.md, "Stage 4", the rules form; shoes'
// RuleConfig, src/config/types/rules.rs:263-372 at v0.3.7):
// - Match: the conditions (ConditionList), or Match as YAML when forms/masks.ts can't read the
//   mask (`all`, `not`, a nested `any`). Which one is decided when the card opens, so a value
//   typed half-way never flips the card. An unchanged Match is written back as it came.
// - Action: Direct, Through an exit, Through a chain of exits (stage 3's ChainEditor and its hop
//   checks) or Block. A chain holding an inline client, or any other shape the chain editor
//   can't show, opens the action as YAML, as the listener's routing choice does.
// - More options: override_address, no_resolve, the deprecated client_proxies, Other fields.
//
// shoes never parses `client_chains` or `override_address` on a block rule (rules.rs:332-336),
// so Block drops both from the entry and keeps them in the card's memory; switching back to an
// allow mode brings them back, in their places. `client_chains` and `client_chain` read the
// same (rules.rs:277-282): the card keeps the spelling the rule has and writes `client_chain`
// for a new chain, as RouteChoice does.
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { siblingsOf, withKey, type Obj } from '../../forms/field-shape'
import { masksKey, readMasks, writeMasks, type Condition } from '../../forms/masks'
import { CONDITION_TYPES, RULE_FIELDS } from '../../forms/registry'
import { expand } from '../../lib/schema-walk'
import ChainEditor from './ChainEditor.vue'
import ConditionList from './ConditionList.vue'
import { pathOf, useForm, useProblems } from './context'
import FieldGroup from './FieldGroup.vue'
import FieldShell from './FieldShell.vue'
import MatchYaml from './MatchYaml.vue'
import { editableHop } from './RouteChoice.vue'

type Mode = 'direct' | 'exit' | 'chain' | 'block' | 'yaml'

const props = defineProps<{
  value: Obj
  /** The path to the rule (a group item). */
  segments: string[]
}>()
const emit = defineEmits<{ update: [Obj] }>()
const { t } = useI18n()
const form = useForm()

const rule = computed(() => props.value)
const parts = computed(() => expand({ $ref: '#/$defs/rule' }, siblingsOf(rule.value), form.root))
const at = (key: string) => [...props.segments, key]
const rulePath = computed(() => pathOf(props.segments))

// ── Match ──
const mk = computed(() => masksKey(rule.value))
const original = props.value[masksKey(props.value)]
const opened = readMasks(original)
const yamlMatch = shallowRef('yaml' in opened)
const conditions = shallowRef<Condition[]>('conditions' in opened ? opened.conditions : [])
let written = JSON.stringify(original ?? null)
// Only this card writes its mask; anything else (a restored draft) is read again.
watch(
  () => rule.value[mk.value],
  (v) => {
    if (JSON.stringify(v ?? null) === written) return
    written = JSON.stringify(v ?? null)
    const view = readMasks(v)
    if ('conditions' in view) conditions.value = view.conditions
  },
)
function setMask(v: unknown) {
  written = JSON.stringify(v ?? null)
  emit('update', withKey(rule.value, mk.value, v))
}
function onConditions(next: Condition[]) {
  conditions.value = next
  // The mask first, as shoes' examples write it, when the rule had none yet.
  const v = writeMasks(next, original)
  if (!Object.hasOwn(rule.value, mk.value) && v !== undefined) {
    written = JSON.stringify(v)
    emit('update', { [mk.value]: v, ...rule.value })
  } else setMask(v)
}
// A Match with nothing typed yet (a new rule's blank condition) goes to YAML as no Match, not as
// `domain_suffix: [""]` flagged required before the operator types; the blank conditions are
// kept here, so Use conditions brings them back while the YAML stays empty.
const NO_VALUES = new Set(['none', 'source', 'composite'])
const typeOf = new Map(CONDITION_TYPES.map((c) => [c.key, c.value]))
const blankConditions = (cs: Condition[]) =>
  cs.length > 0 && cs.every((c) => !NO_VALUES.has(typeOf.get(c.type) ?? '') && c.values.every((v) => String(v).trim() === ''))
const parked = shallowRef<Condition[] | null>(null)
const readable = computed(() => {
  const v = rule.value[mk.value]
  return v === undefined ? parked.value !== null : 'conditions' in readMasks(v)
})
function toYaml() {
  if (rule.value[mk.value] !== undefined && blankConditions(conditions.value)) {
    parked.value = conditions.value
    setMask(undefined)
  } else parked.value = null
  yamlMatch.value = true
}
function toConditions() {
  const v = rule.value[mk.value]
  if (v === undefined && parked.value) {
    const back = parked.value
    parked.value = null
    yamlMatch.value = false
    onConditions(back)
    return
  }
  const view = readMasks(v)
  if (!('conditions' in view)) return
  conditions.value = view.conditions
  yamlMatch.value = false
}

// ── Action ──
const pick = (o: Obj, ...names: string[]) => names.find((n) => Object.hasOwn(o, n))
/** The chain's key as the rule spells it; `client_chain` for a new one (RouteChoice writes that). */
const chainKey = computed(() => pick(rule.value, 'client_chains', 'client_chain') ?? 'client_chain')
const proxiesKey = computed(() => pick(rule.value, 'client_proxies', 'client_proxy'))
const chain = computed(() => rule.value[chainKey.value])
const filled = (v: unknown) => v !== undefined && v !== null

function modeOf(r: Obj): Mode {
  if (r.action === 'block') return 'block'
  const c = r[chainKey.value]
  if (c === undefined || c === null) return 'direct'
  if (typeof c === 'string') return 'exit'
  // An empty list opens as a chain, flagged there: an empty chain editor never means direct.
  if (Array.isArray(c) && c.every(editableHop)) return 'chain'
  return 'yaml'
}
const mode = computed(() => modeOf(rule.value))
const exits = computed(() => [...form.clientGroups.keys()])
const exitName = computed(() => (typeof chain.value === 'string' ? chain.value : ''))
const exitChoices = computed(() => (exitName.value === '' || exits.value.includes(exitName.value) ? exits.value : [...exits.value, exitName.value]))
const hops = computed(() => (Array.isArray(chain.value) ? chain.value : []))

// What a switch took out of the rule, so switching back brings it back where it was.
const ABSENT = Symbol('absent')
const memory: Partial<Record<Mode, unknown>> = {}
let override: unknown = ABSENT
let action: unknown = ABSENT
let order: string[] | null = null
const yamlRemembered = shallowRef(mode.value === 'yaml')

/** `obj` with the keys in `keys` first, in that order, and any others after them. */
function reorder(obj: Obj, keys: string[]): Obj {
  const out: Obj = {}
  for (const k of keys) if (Object.hasOwn(obj, k)) out[k] = obj[k]
  for (const [k, v] of Object.entries(obj)) if (!Object.hasOwn(out, k)) out[k] = v
  return out
}
const firstHop = (v: unknown) => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : undefined)

function setMode(next: Mode) {
  const now = mode.value
  if (next === now) return
  let r = rule.value
  const ck = chainKey.value
  if (now !== 'block' && filled(r[ck])) memory[now] = r[ck]
  if (next === 'block') {
    order = Object.keys(r)
    action = Object.hasOwn(r, 'action') ? r.action : ABSENT
    override = Object.hasOwn(r, 'override_address') ? r.override_address : ABSENT
    r = withKey(withKey(r, ck, undefined), 'override_address', undefined)
    emit('update', withKey(r, 'action', 'block'))
    return
  }
  if (now === 'block') {
    // Back to allow: the action as it was before Block (absent means allow), or allow.
    r = withKey(r, 'action', action === ABSENT ? (order ? undefined : 'allow') : action === 'block' ? 'allow' : action)
    if (override !== ABSENT) r = withKey(r, 'override_address', override)
    override = ABSENT
  }
  let value: unknown
  if (next === 'exit') value = typeof memory.exit === 'string' ? memory.exit : (firstHop(memory.chain) ?? exits.value[0] ?? '')
  else if (next === 'chain')
    value = Array.isArray(memory.chain) ? memory.chain : [typeof memory.exit === 'string' ? memory.exit : (exits.value[0] ?? '')]
  else if (next === 'yaml') value = memory.yaml
  r = withKey(r, ck, value)
  if (order) r = reorder(r, order)
  emit('update', r)
}
const set = (key: string, v: unknown) => emit('update', withKey(rule.value, key, v))

const MODES = computed<Mode[]>(() => (yamlRemembered.value || mode.value === 'yaml' ? ['direct', 'exit', 'chain', 'block', 'yaml'] : ['direct', 'exit', 'chain', 'block']))
const disabled = (m: Mode) => (m === 'exit' || m === 'chain') && !exits.value.length && m !== mode.value
const actionPath = computed(() => pathOf(at('action')))
const chainPath = computed(() => pathOf(at(chainKey.value)))
// The action field shows the action's problems, and an exit's (they sit on the chain's key).
const actionProblems = useProblems(() => (mode.value === 'exit' ? [actionPath.value, chainPath.value] : [actionPath.value]))
const actionHelp = computed(() => {
  if ((mode.value === 'exit' || mode.value === 'chain') && !exits.value.length) return t('forms.route.rules.noExits')
  if (mode.value === 'direct' && proxiesKey.value && filled(rule.value[proxiesKey.value])) return t('forms.rule.proxiesNote')
  if (mode.value === 'block') return t('forms.rule.blockHelp')
  return t('forms.help.ruleAction')
})

// More options: no override_address under Block (shoes ignores it), unless one is set already.
const skip = computed(() => (mode.value === 'block' && !Object.hasOwn(rule.value, 'override_address') ? ['override_address'] : []))
// What shoes only warns about (ruleGroupWarnings), under this rule: shown, never blocking.
const ruleWarnings = computed(() => form.warnings.value.filter((w) => w.path === rulePath.value || w.path.startsWith(`${rulePath.value}.`)))
</script>

<template>
  <div class="rule-body">
    <FieldGroup
      :value="rule"
      :fields="RULE_FIELDS"
      :parts="parts"
      :segments="segments"
      :name="`rule-${rulePath}`"
      :custom="['masks', 'action', 'client_chains']"
      :skip="skip"
      @update="emit('update', $event)"
    >
      <template #field-masks>
        <div v-if="yamlMatch" class="rule-match" data-match-yaml>
          <MatchYaml :value="rule[mk]" :segments="at(mk)" :label="t('forms.rule.matchYaml')" :help="readable ? t('forms.rule.matchYamlChosenHelp') : t('forms.rule.matchYamlHelp')" @update="setMask" />
          <div v-if="readable">
            <button type="button" class="ui-btn ui-btn--small" data-match-conditions @click="toConditions">{{ t('forms.rule.toConditions') }}</button>
          </div>
        </div>
        <fieldset v-else class="rule-match" data-match-conditions-list>
          <legend class="rule-match-title">{{ t('forms.field.ruleMatch') }}</legend>
          <p class="rule-match-help">{{ t('forms.help.ruleMatch') }}</p>
          <ConditionList :conditions="conditions" :value="rule[mk]" :segments="at(mk)" @update="onConditions" />
          <div>
            <button type="button" class="ui-btn ui-btn--ghost ui-btn--small" data-match-to-yaml @click="toYaml">{{ t('forms.rule.toYaml') }}</button>
          </div>
        </fieldset>
      </template>
      <template #field-action>
        <FieldShell
          :path="actionPath"
          :label="t('forms.field.ruleAction')"
          :help="actionHelp"
          :problems="actionProblems.shown()"
          :submitted="actionProblems.submitted.value"
          @touch="actionProblems.touch()"
        >
          <template #default="{ id, describedby, invalid }">
            <div class="form-row">
              <select
                :id="id"
                class="form-input"
                data-rule-action
                :value="mode"
                :aria-describedby="describedby"
                :aria-invalid="invalid"
                @change="setMode(($event.target as HTMLSelectElement).value as Mode)"
              >
                <option v-for="m in MODES" :key="m" :value="m" :disabled="disabled(m)">{{ t(`forms.rule.action.${m}`) }}</option>
              </select>
              <select
                v-if="mode === 'exit'"
                class="form-input"
                data-rule-exit
                :value="exitName"
                :aria-label="t('forms.route.rules.exitLabel')"
                :aria-describedby="describedby"
                :aria-invalid="invalid"
                @change="set(chainKey, ($event.target as HTMLSelectElement).value)"
              >
                <option v-for="g in exitChoices" :key="g" :value="g">{{ g }}</option>
              </select>
            </div>
          </template>
        </FieldShell>
        <ChainEditor v-if="mode === 'chain'" :hops="hops" :segments="at(chainKey)" @update="set(chainKey, $event)" />
        <div v-if="mode === 'yaml'" data-route-yaml>
          <MatchYaml :value="chain" :segments="at(chainKey)" :label="t('forms.rule.routeYaml')" :help="t('forms.rule.routeYamlHelp')" @update="set(chainKey, $event)" />
        </div>
      </template>
    </FieldGroup>
    <p v-for="(w, i) in ruleWarnings" :key="i" class="rule-warning" data-warning>{{ t(w.messageKey, w.params ?? {}) }}</p>
  </div>
</template>

<style scoped>
.rule-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}

.rule-match {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.rule-match-title {
  padding: 0;
  font-size: 0.8rem;
  font-weight: 500;
  color: var(--text-secondary);
}

.rule-match-help {
  font-size: 0.75rem;
  line-height: 1.45;
  color: var(--text-muted);
}

.rule-warning {
  font-size: 0.78rem;
  line-height: 1.4;
  color: var(--warning);
  overflow-wrap: anywhere;
}

/* A shape beside the colour, so the warning doesn't rest on colour alone. */
.rule-warning::before {
  content: '! ';
  font-weight: 700;
}
</style>
