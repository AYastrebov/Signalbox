<script setup lang="ts">
// A field whose value is a small mapping of its own, from the overlay's `fields`
// (forms/registry/nested.ts): a nested FieldGroup in a frame, so `tcp_settings`, `h2mux`, the
// XHTTP limits and the rest are fields rather than a YAML block. Three kinds:
// - a mapping: an emptied group writes no key, which shoes reads the same as `{}`;
// - `presence` (`h2mux`, Trojan's `shadowsocks`): a switch adds or removes the key, since shoes
//   turns the feature on whenever the key is there, even empty. Switched off, the values wait in
//   memory, so switching back brings them back. The slot replaces its fields (AmneziaFields.vue);
// - `item` (`users`): a list of such mappings, one card each, or one on its own (OneOrSome,
//   kept single while it's the only one, card-list.ts).
// A value of another shape (adopted, or typed in YAML) falls back to SchemaField's YAML block.
import { computed, shallowRef, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj, siblingsOf, type Obj } from '../../forms/field-shape'
import type { FieldSpec } from '../../forms/registry'
import { expand, type Schema } from '../../lib/schema-walk'
import { useCardList } from './card-list'
import { pathOf, useForm, useProblems } from './context'
import FieldGroup from './FieldGroup.vue'
import SchemaField from './SchemaField.vue'

const props = defineProps<{
  spec: FieldSpec
  /** The field's schemas, as FieldGroup found them. */
  schemas: Schema[]
  value: unknown
  segments: string[]
}>()
const emit = defineEmits<{ update: [unknown] }>()
const { t, te } = useI18n()
const form = useForm()
const uid = useId()

const fields = computed(() => props.spec.fields ?? [])
const label = computed(() => t(props.spec.labelKey))
const help = computed(() => (props.spec.helpKey && te(props.spec.helpKey) ? t(props.spec.helpKey) : undefined))
const path = computed(() => pathOf(props.segments))
const isList = !!props.spec.item

const absent = (v: unknown) => v === undefined || v === null
const fallback = computed(() => {
  const v = props.value
  if (absent(v)) return false
  return isList ? !(isObj(v) || (Array.isArray(v) && v.every(isObj))) : !isObj(v)
})

/** The schema parts for one mapping: the field's own, or a list item's. */
function partsOf(nodes: unknown[], v: Obj): Schema[] {
  const out: Schema[] = []
  for (const n of nodes) expand(n, siblingsOf(v), form.root, out)
  return out
}
const own = computed(() => partsOf(props.schemas, {}))
// A list item is the single mapping the field also takes, or the list's `items`.
const itemNodes = computed(() => [...own.value.filter((p) => p.properties), ...own.value.flatMap((p) => (p.items ? [p.items] : []))])

const obj = computed<Obj>(() => (isObj(props.value) ? props.value : {}))

// A mapping: its own problems (a missing key under it is its field's) show on the frame.
const problems = useProblems(() => (props.spec.presence || isList || fallback.value ? [] : [path.value]))
const write = (next: Obj) => emit('update', Object.keys(next).length ? next : undefined)

// Presence: on whenever the key holds a mapping.
const on = computed(() => isObj(props.value))
let remembered: Obj | null = null
const switchSpec = computed<FieldSpec>(() => ({ key: props.spec.key, section: props.spec.section, labelKey: props.spec.labelKey, helpKey: props.spec.helpKey }))
const BOOLEAN: Schema[] = [{ type: 'boolean' }]
function toggle(next: unknown) {
  if (next === true) emit('update', remembered ?? { ...props.spec.seed })
  else {
    if (isObj(props.value)) remembered = props.value
    emit('update', undefined)
  }
}

// A list of mappings.
const root = shallowRef<HTMLElement | null>(null)
const cards = useCardList({ value: () => props.value, segments: () => props.segments, emit: (v) => emit('update', v), root, attr: 'item' })
const listProblems = useProblems(() => (isList && !fallback.value && !cards.single.value ? [path.value] : []))
const itemKey = (k: string) => `forms.${props.spec.item}.${k}`
function legend(item: unknown, i: number) {
  const name = isObj(item) && typeof item.name === 'string' ? item.name : ''
  return name ? t(itemKey('legendNamed'), { n: i + 1, name }) : t(itemKey('legend'), { n: i + 1 })
}
</script>

<template>
  <SchemaField
    v-if="fallback"
    :spec="spec"
    :schemas="schemas"
    :value="value"
    :required="false"
    :segments="segments"
    :siblings="{}"
    @update="emit('update', $event)"
  />

  <div v-else-if="spec.presence" class="presence" :data-subgroup="path">
    <SchemaField :spec="switchSpec" :schemas="BOOLEAN" :value="on" :required="true" :segments="segments" :siblings="{}" @update="toggle" />
    <div v-if="on" class="subgroup" role="group" :aria-label="label">
      <slot :value="obj" :parts="partsOf(schemas, obj)">
        <FieldGroup nested :value="obj" :fields="fields" :parts="partsOf(schemas, obj)" :segments="segments" :name="spec.key" @update="emit('update', $event)" />
      </slot>
    </div>
  </div>

  <section v-else-if="isList" ref="root" class="subgroup-list" :data-subgroup="path">
    <h3 class="subgroup-title">{{ label }}</h3>
    <p v-if="help" class="subgroup-help">{{ help }}</p>
    <p v-for="(p, i) in listProblems.shown()" :key="i" class="subgroup-error" :role="listProblems.submitted.value ? 'alert' : undefined">
      {{ t(p.messageKey, p.params ?? {}) }}
    </p>
    <fieldset v-for="(item, i) in cards.list.value" :key="cards.keyOf(i)" class="subgroup" :data-item="i">
      <legend class="subgroup-legend">{{ legend(item, i) }}</legend>
      <div class="subgroup-actions">
        <button type="button" class="ui-btn ui-btn--danger ui-btn--small" data-item-remove :aria-label="t(itemKey('removeLabelled'), { n: i + 1 })" @click="cards.remove(i)">
          {{ t('forms.target.remove') }}
        </button>
      </div>
      <FieldGroup
        nested
        :value="isObj(item) ? item : {}"
        :fields="fields"
        :parts="partsOf(itemNodes, isObj(item) ? item : {})"
        :segments="cards.at(i)"
        :name="`${spec.key}-${i}`"
        @update="cards.set(i, $event)"
      />
    </fieldset>
    <div class="subgroup-add">
      <button type="button" class="ui-btn ui-btn--tinted" data-item-add @click="cards.add({})">{{ t(itemKey('add')) }}</button>
    </div>
  </section>

  <fieldset v-else class="subgroup" :data-subgroup="path" :aria-describedby="help ? `${uid}-help` : undefined">
    <legend class="subgroup-legend">{{ label }}</legend>
    <p v-if="help" :id="`${uid}-help`" class="subgroup-help">{{ help }}</p>
    <p v-for="(p, i) in problems.shown()" :key="i" class="subgroup-error" :role="problems.submitted.value ? 'alert' : undefined">
      {{ t(p.messageKey, p.params ?? {}) }}
    </p>
    <FieldGroup nested :value="obj" :fields="fields" :parts="partsOf(schemas, obj)" :segments="segments" :name="spec.key" @update="write" />
  </fieldset>
</template>

<style scoped>
.presence,
.subgroup-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

.subgroup {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
  margin: 0;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

.subgroup-title,
.subgroup-legend {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.subgroup-title {
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.subgroup-legend {
  padding: 0 6px;
}

.subgroup-help {
  font-size: 0.75rem;
  color: var(--text-muted);
}

.subgroup-list > .subgroup-help {
  margin-top: -8px;
}

.subgroup-error {
  font-size: 0.78rem;
  color: var(--danger);
}

.subgroup-actions {
  display: flex;
  justify-content: flex-end;
}

.subgroup-add {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

@media (max-width: 480px) {
  .subgroup {
    padding: 12px;
  }
}
</style>
