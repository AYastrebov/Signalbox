<script setup lang="ts">
// One mapping's fields, from the overlay: the main ones in order, the rest under "More
// options" with an Other fields block for keys the overlay doesn't know. A field edits the
// key it came in as (an alias stays an alias); see sourceKey in forms/field-shape.ts. A field
// with the `identity` widget (a TLS target's or `quic_settings`' `certificate_source`) renders
// IdentityChoice, which edits `cert` and `key` with it, so those two don't render on their own.
// A field with `fields` (`tcp_settings`, `h2mux`, `users`) renders SubgroupField, a nested
// FieldGroup; a nested group with nothing under More options has no disclosure, and shows its
// Other fields only when it holds an unknown key.
import { computed, shallowRef } from 'vue'
import { knownKeys, sourceKey, withKey, type Obj } from '../../forms/field-shape'
import { splitKnown } from '../../forms/entry-yaml'
import type { FieldSpec } from '../../forms/registry'
import { propertiesOf, type Schema } from '../../lib/schema-walk'
import IdentityChoice from './IdentityChoice.vue'
import MoreOptions from './MoreOptions.vue'
import OtherFields from './OtherFields.vue'
import SchemaField from './SchemaField.vue'
import SubgroupField from './SubgroupField.vue'

const props = defineProps<{
  value: Obj
  fields: FieldSpec[]
  /** The schema parts that apply to this mapping (schema-walk's expand). */
  parts: Schema[]
  segments: string[]
  name: string
  /** Rendered by the parent through the `field-<key>` slot. */
  custom?: string[]
  /** Known keys rendered elsewhere, or not at all (`type`). */
  skip?: string[]
  locked?: string[]
  /** Sits under another field (SubgroupField): no More options unless some field goes there. */
  nested?: boolean
}>()
const emit = defineEmits<{ update: [Obj]; generated: [key: string, out: Record<string, string>] }>()

const schemaProps = computed(() => propertiesOf(props.parts))
const required = computed(() => new Set(props.parts.flatMap((p) => (Array.isArray(p.required) ? p.required.map(String) : []))))

interface Row {
  spec: FieldSpec
  key: string
  schemas: Schema[]
  custom: boolean
}
const identity = computed(() => props.fields.some((f) => f.widget === 'identity'))
const rows = computed<Row[]>(() =>
  props.fields
    .filter((f) => !f.aliasOf && !props.skip?.includes(f.key) && !(identity.value && (f.key === 'cert' || f.key === 'key')))
    .map((spec) => {
      const key = sourceKey(props.value, spec, props.fields)
      return {
        spec,
        key,
        schemas: schemaProps.value.get(key) ?? schemaProps.value.get(spec.key) ?? [],
        custom: !!props.custom?.includes(spec.key),
      }
    }),
)
const mainRows = computed(() => rows.value.filter((r) => r.spec.section === 'main'))
const moreRows = computed(() => rows.value.filter((r) => r.spec.section === 'more'))

const split = computed(() => splitKnown(props.value, knownKeys(props.value, props.fields, props.skip)))
// Every key the group renders, set or not (aliases too), except one already sitting in Other
// fields: typed there, those are ignored rather than written.
const owned = computed(() => {
  const keys = new Set([...props.fields.map((f) => f.key), ...(props.skip ?? []), ...(props.custom ?? [])])
  return [...keys].filter((k) => !Object.hasOwn(split.value.other, k))
})
const hasOther = computed(() => Object.keys(split.value.other).length > 0)
// Open "More options" when it holds something already set, so nothing set is hidden.
const moreOpen = shallowRef(hasOther.value || moreRows.value.some((r) => Object.hasOwn(props.value, r.key)))

const set = (key: string, v: unknown) => emit('update', withKey(props.value, key, v))
const at = (key: string) => [...props.segments, key]
</script>

<template>
  <div class="field-group">
    <template v-for="row in mainRows" :key="row.spec.key">
      <slot v-if="row.custom" :name="`field-${row.spec.key}`" :field-key="row.key" />
      <IdentityChoice v-else-if="row.spec.widget === 'identity'" :value="value" :fields="fields" :parts="parts" :segments="segments" @update="emit('update', $event)" />
      <SubgroupField
        v-else-if="row.spec.fields"
        :spec="row.spec"
        :schemas="row.schemas"
        :value="value[row.key]"
        :segments="at(row.key)"
        @update="set(row.key, $event)"
      />
      <SchemaField
        v-else
        :spec="row.spec"
        :schemas="row.schemas"
        :value="value[row.key]"
        :required="required.has(row.key)"
        :segments="at(row.key)"
        :siblings="value"
        :locked="locked?.includes(row.spec.key)"
        @update="set(row.key, $event)"
        @generated="emit('generated', row.key, $event)"
      />
      <slot :name="`after-${row.spec.key}`" />
    </template>
    <MoreOptions v-if="!nested || moreRows.length" v-model:open="moreOpen">
      <template v-for="row in moreRows" :key="row.spec.key">
        <slot v-if="row.custom" :name="`field-${row.spec.key}`" :field-key="row.key" />
        <SubgroupField
          v-else-if="row.spec.fields"
          :spec="row.spec"
          :schemas="row.schemas"
          :value="value[row.key]"
          :segments="at(row.key)"
          @update="set(row.key, $event)"
        />
        <SchemaField
          v-else
          :spec="row.spec"
          :schemas="row.schemas"
          :value="value[row.key]"
          :required="required.has(row.key)"
          :segments="at(row.key)"
          :siblings="value"
          :locked="locked?.includes(row.spec.key)"
          @update="set(row.key, $event)"
          @generated="emit('generated', row.key, $event)"
        />
      </template>
      <OtherFields :known="split.known" :other="split.other" :owned="owned" :segments="segments" :name="name" @update="emit('update', $event)" />
    </MoreOptions>
    <OtherFields v-else-if="hasOther" :known="split.known" :other="split.other" :owned="owned" :segments="segments" :name="name" @update="emit('update', $event)" />
  </div>
</template>

<style scoped>
.field-group {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  min-width: 0;
}
</style>
