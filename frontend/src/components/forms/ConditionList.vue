<script lang="ts">
/** A mask's problems as the outermost list holds them (`useProblems`). */
export interface Scope {
  shown: () => FieldProblem[]
  touch: () => void
  submitted: { readonly value: boolean }
}
</script>

<script setup lang="ts">
// A rule's Match as a list of conditions, any of which matches (specs/27-protocol-forms.md,
// "Stage 4", the Match table; forms/masks.ts reads and writes them). Each condition is a type
// from CONDITION_TYPES and its values. The rule-set group condition (`{rule_source_group}`)
// names a rule-set group only: a policy group there is refused (rules/compile.rs:192-210 at
// v0.3.7), so the picker lists the `rule_source_group` entries. The list never offers to remove the last value
// of a condition: remove the condition instead.
//
// `all`, `any` and `not` (spec 28 B10) are conditions that hold conditions: each shows this same
// list, nested, for the conditions inside it. An `all` or `any` writes its children as a list
// item each (`nested`), a `not` as a rule's whole Match is written. The outermost list owns the
// mask's problems and hands them down (`scope`).
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj, type Obj } from '../../forms/field-shape'
import { isComposite, type Condition } from '../../forms/masks'
import { CONDITION_TYPES } from '../../forms/registry'
import type { ConditionType } from '../../forms/registry/types'
import { isSourceGroup } from '../../forms/routing-rules'
import type { FieldProblem } from '../../forms/rules'
import { pathOf, useForm, useProblems } from './context'
import FieldShell from './FieldShell.vue'
import RuleSourceFields from './RuleSourceFields.vue'

const props = defineProps<{
  conditions: Condition[]
  /** The mask as written now: where each condition's problems sit depends on its shape. */
  value: unknown
  /** The path to the mask, ending with its key (`masks` or `mask`), or to a nested list (ending with `all`, `any` or `not`). */
  segments: string[]
  /** The children of an `all` or `any`: one list item each, a mask condition a string or a `{masks}` leaf. */
  nested?: boolean
  /** A nested list's number prefix: the conditions inside condition 2 are 2.1, 2.2, … */
  number?: string
  /** The mask's problems, from the outermost list. */
  scope?: Scope
}>()
const emit = defineEmits<{ update: [Condition[]] }>()
defineOptions({ name: 'ConditionList' })
const { t } = useI18n()
const form = useForm()

const typeSpec = (type: string): ConditionType | undefined => CONDITION_TYPES.find((c) => c.key === type)
const kindOf = (type: string): ConditionType['value'] => typeSpec(type)?.value ?? 'names'
const choicesOf = (type: string): readonly string[] => typeSpec(type)?.choices ?? []

const sourceGroups = computed(() => [...form.ruleGroups].flatMap(([name, g]) => (isSourceGroup(g) ? [name] : [])))
const groupChoices = (current: string) => (current === '' || sourceGroups.value.includes(current) ? sourceGroups.value : [...sourceGroups.value, current])
const typeDisabled = (key: string, current: string) => key === 'rule_source_group' && current !== 'rule_source_group' && !sourceGroups.value.length

/**
 * Where each condition sits in the mask: one condition is the mask itself; in a list (or a
 * top-level `any`) a legacy condition takes a slot per string and any other one slot.
 */
const slots = computed<string[][]>(() => {
  const base = props.segments
  if (props.nested) return props.conditions.map((_, i) => [...base, String(i)])
  if (props.conditions.length <= 1) return props.conditions.map(() => base)
  const prefix = isObj(props.value) && Array.isArray(props.value.any) ? [...base, 'any'] : base
  let k = 0
  return props.conditions.map((c) => {
    const at = [...prefix, String(k)]
    k += c.type === 'legacy' ? Math.max(c.values.length, 1) : 1
    return at
  })
})
const pathsOf = (i: number): string[] => {
  const c = props.conditions[i]
  const at = slots.value[i]
  // In an `all` or `any`: one mask is the item itself, several sit in its `{masks}` leaf.
  if (props.nested) return c.type === 'legacy' && c.values.length > 1 ? c.values.map((_, j) => pathOf([...at, 'masks', String(j)])) : [pathOf(at)]
  if (props.conditions.length > 1 && c.type === 'legacy') {
    const head = at.slice(0, -1)
    const start = Number(at[at.length - 1])
    return c.values.map((_, j) => pathOf([...head, String(start + j)]))
  }
  return [pathOf(at)]
}

const path = computed(() => pathOf(props.segments))
// One claim for the whole mask; each condition shows the problems under its slots, and the
// list the ones on the mask itself (no condition left).
const problems: Scope = props.scope ?? useProblems(() => path.value, true)
const under = (p: string, base: string) => p === base || p.startsWith(`${base}.`)
// A rule-set file's problems show on its own fields, and a nested list's in that list.
const shownFor = (i: number) =>
  props.conditions[i].type === 'path' || isComposite(props.conditions[i].type) ? [] : problems.shown().filter((p) => pathsOf(i).some((base) => under(p.path, base)))
// On the list itself: no condition left. One condition written as the mask itself has them.
const listShown = () => (props.conditions.length === 1 && !props.nested ? [] : problems.shown().filter((p) => p.path === path.value))

/** The number a condition is called by: 2, or 2.1 inside condition 2. */
const num = (i: number) => (props.number ? `${props.number}.${i + 1}` : String(i + 1))
/** The value written at a path under the mask, for a nested `not`'s own shape. */
const valueAt = (segments: string[]): unknown => {
  let v: unknown = props.value
  for (const key of segments.slice(props.segments.length)) v = Array.isArray(v) ? v[Number(key)] : isObj(v) ? v[key] : undefined
  return v
}
const BLANK: Condition = { type: 'domain_suffix', values: [''] }

const PLACEHOLDERS: Partial<Record<ConditionType['value'], string>> = {
  names: 'example.com',
  cidrs: '10.0.0.0/8',
  ports: '443',
  ranges: '1000:2000',
  legacy: 'example.com',
}

function write(next: Condition[]) {
  problems.touch()
  emit('update', next)
}
const setAt = (i: number, c: Condition) => write(props.conditions.map((x, j) => (j === i ? c : x)))
const strings = (c: Condition) => c.values.filter((v) => v !== '').map(String)

/** A new type keeps the values that still make sense: names stay names, ports stay numbers. */
function setType(i: number, type: string) {
  const c = props.conditions[i]
  const kind = kindOf(type)
  // A condition turned into all, any or not goes inside it; between those three the
  // conditions inside stay.
  if (kind === 'composite') return setAt(i, { type, values: [], children: c.children ?? [c] })
  if (c.children) return setAt(i, c.children.length === 1 && c.children[0].type === type ? c.children[0] : { ...BLANK, type, ...leafStart(type) })
  let values: Array<string | number>
  if (kind === 'group') values = [sourceGroups.value[0] ?? '']
  // Nothing picked yet: the rules ask for one (an empty list never matches in shoes).
  else if (kind === 'none' || kind === 'source' || kind === 'choices') values = []
  else if (kind === 'ports') {
    const nums = strings(c).filter((s) => /^\d+$/.test(s)).map(Number)
    values = nums.length ? nums : ['']
  } else {
    const kept = ['group', 'source', 'choices'].includes(kindOf(c.type)) ? [] : strings(c)
    values = kept.length ? kept : ['']
  }
  const next: Condition = { type, values }
  if (kind === 'source') next.source = { path: '' }
  setAt(i, next)
}
function setValue(i: number, j: number, text: string) {
  const c = props.conditions[i]
  const v: string | number = kindOf(c.type) === 'ports' && /^\d+$/.test(text.trim()) ? Number(text.trim()) : text
  setAt(i, { ...c, values: c.values.map((x, k) => (k === j ? v : x)) })
}
/** Picks stay in the order shoes lists them, whatever order they were ticked in. */
function toggleChoice(i: number, choice: string, on: boolean) {
  const c = props.conditions[i]
  const picked = new Set(c.values.map(String))
  if (on) picked.add(choice)
  else picked.delete(choice)
  setAt(i, { ...c, values: choicesOf(c.type).filter((x) => picked.has(x)) })
}
const helpFor = (c: Condition): string | undefined => {
  if (c.type === 'legacy') return t('forms.condition.legacyHelp')
  if (c.type === 'any_destination') return t('forms.condition.anyDestinationHelp')
  // What all, any and not mean sits under their picker, above the conditions inside.
  if (isComposite(c.type)) return undefined
  const key = typeSpec(c.type)?.helpKey
  return key ? t(key) : undefined
}
const insideHelp = (c: Condition) => t(typeSpec(c.type)?.helpKey ?? '')
const addValue = (i: number) => setAt(i, { ...props.conditions[i], values: [...props.conditions[i].values, ''] })
const removeValue = (i: number, j: number) => setAt(i, { ...props.conditions[i], values: props.conditions[i].values.filter((_, k) => k !== j) })
const remove = (i: number) => write(props.conditions.filter((_, j) => j !== i))
const add = () => write([...props.conditions, { ...BLANK, values: [''] }])
/** What a condition of `type` starts with, coming from one that held conditions. */
function leafStart(type: string): Partial<Condition> {
  const kind = kindOf(type)
  if (kind === 'group') return { values: [sourceGroups.value[0] ?? ''] }
  if (kind === 'none' || kind === 'choices') return { values: [] }
  if (kind === 'source') return { values: [], source: { path: '' } }
  return { values: [''] }
}
const setSource = (i: number, source: unknown) => setAt(i, { ...props.conditions[i], source: isObj(source) ? (source as Obj) : { path: String(source ?? '') } })
const valueList = (c: Condition) => (c.values.length ? c.values : [''])
</script>

<template>
  <div class="conditions" :data-conditions="path">
    <p v-for="(p, k) in listShown()" :key="k" class="conditions-problem" :role="problems.submitted.value ? 'alert' : undefined">
      {{ t(p.messageKey, p.params ?? {}) }}
    </p>
    <FieldShell
      v-for="(c, i) in conditions"
      :key="i"
      group
      :path="pathsOf(i)[0]"
      :label="t('forms.condition.legend', { n: num(i) })"
      :help="helpFor(c)"
      :problems="shownFor(i)"
      :submitted="problems.submitted.value"
      :data-condition="i"
      @touch="problems.touch()"
    >
      <template #default="{ describedby, invalid }">
        <div class="form-row">
          <select
            class="form-input"
            data-condition-type
            :value="c.type"
            :aria-label="t('forms.condition.typeLabel', { n: num(i) })"
            :aria-describedby="describedby"
            @change="setType(i, ($event.target as HTMLSelectElement).value)"
          >
            <option v-for="ct in CONDITION_TYPES" :key="ct.key" :value="ct.key" :disabled="typeDisabled(ct.key, c.type)">{{ t(ct.labelKey) }}</option>
          </select>
          <button type="button" class="ui-btn ui-btn--ghost ui-btn--small" data-condition-remove :aria-label="t('forms.condition.removeLabelled', { n: num(i) })" @click="remove(i)">
            {{ t('forms.target.remove') }}
          </button>
        </div>
        <select
          v-if="kindOf(c.type) === 'group'"
          class="form-input"
          data-condition-group
          :value="String(c.values[0] ?? '')"
          :aria-label="t('forms.condition.groupLabel', { n: num(i) })"
          :aria-describedby="describedby"
          :aria-invalid="invalid"
          @change="setValue(i, 0, ($event.target as HTMLSelectElement).value)"
        >
          <option v-if="!c.values[0]" value="" disabled>{{ t('forms.condition.groupPick') }}</option>
          <option v-for="g in groupChoices(String(c.values[0] ?? ''))" :key="g" :value="g">{{ g }}</option>
        </select>
        <p v-if="kindOf(c.type) === 'group' && !sourceGroups.length" class="conditions-note">{{ t('forms.condition.noSourceGroups') }}</p>
        <div
          v-else-if="kindOf(c.type) === 'choices'"
          class="checks"
          role="group"
          data-condition-choices
          :aria-label="t('forms.condition.choicesLabel', { n: num(i) })"
        >
          <label v-for="ch in choicesOf(c.type)" :key="ch" class="check">
            <input
              type="checkbox"
              :data-condition-choice="ch"
              :checked="c.values.includes(ch)"
              :aria-describedby="describedby"
              :aria-invalid="invalid"
              @change="toggleChoice(i, ch, ($event.target as HTMLInputElement).checked)"
            />
            <code class="check-value">{{ ch }}</code>
          </label>
        </div>
        <p v-if="kindOf(c.type) === 'composite'" class="conditions-note" data-condition-inside-help>{{ insideHelp(c) }}</p>
        <ConditionList
          v-if="kindOf(c.type) === 'composite'"
          class="conditions-inside"
          :conditions="c.children ?? []"
          :value="valueAt([...slots[i], c.type])"
          :segments="[...slots[i], c.type]"
          :nested="c.type !== 'not'"
          :number="num(i)"
          :scope="problems"
          @update="setAt(i, { ...c, children: $event })"
        />
        <RuleSourceFields v-if="c.type === 'path'" :value="c.source ?? { path: '' }" :segments="slots[i]" @update="setSource(i, $event)" />
        <template v-else-if="!['none', 'group', 'choices', 'composite', 'source'].includes(kindOf(c.type))">
          <div v-for="(v, j) in valueList(c)" :key="j" class="form-row">
            <input
              class="form-input"
              data-condition-value
              :type="kindOf(c.type) === 'ports' ? 'number' : 'text'"
              :inputmode="kindOf(c.type) === 'ports' ? 'numeric' : undefined"
              :min="kindOf(c.type) === 'ports' ? 1 : undefined"
              :max="kindOf(c.type) === 'ports' ? 65535 : undefined"
              :value="String(v)"
              :placeholder="PLACEHOLDERS[kindOf(c.type)]"
              autocapitalize="off"
              spellcheck="false"
              :aria-label="t('forms.condition.valueLabel', { n: num(i), m: j + 1 })"
              :aria-describedby="describedby"
              :aria-invalid="invalid"
              @input="setValue(i, j, ($event.target as HTMLInputElement).value)"
            />
            <button
              v-if="c.values.length > 1"
              type="button"
              class="ui-btn ui-btn--ghost ui-btn--small"
              data-condition-value-remove
              :aria-label="t('forms.condition.removeValueLabelled', { n: num(i), m: j + 1 })"
              @click="removeValue(i, j)"
            >
              {{ t('forms.target.remove') }}
            </button>
          </div>
          <div>
            <button type="button" class="ui-btn ui-btn--small" data-condition-value-add @click="addValue(i)">{{ t('forms.condition.addValue') }}</button>
          </div>
        </template>
      </template>
    </FieldShell>
    <div class="conditions-add">
      <button type="button" class="ui-btn ui-btn--tinted ui-btn--small" data-condition-add :aria-label="number ? t('forms.condition.addInside', { n: number }) : undefined" @click="add">
        {{ t('forms.condition.add') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.conditions {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

.conditions > .field {
  padding: 12px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-sm);
}

.conditions-inside {
  padding-left: 12px;
  border-left: 2px solid var(--border);
}

.conditions-problem {
  font-size: 0.78rem;
  color: var(--danger);
}

.conditions-note {
  font-size: 0.75rem;
  color: var(--text-muted);
}

.checks {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
}

.check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  font-size: 0.78rem;
  color: var(--text-secondary);
}

.check-value {
  font-family: var(--font-mono);
}

@media (max-width: 768px), (pointer: coarse) {
  .check {
    min-height: 44px;
  }
}

.conditions-add {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
