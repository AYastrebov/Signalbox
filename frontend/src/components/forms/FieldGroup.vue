<script setup lang="ts">
// One mapping's fields, from the overlay: the main ones in order, the rest under "More
// options" with an Other fields block for keys the overlay doesn't know. A field edits the
// key it came in as (an alias stays an alias); see sourceKey in forms/field-shape.ts. A field
// with the `identity` widget (a TLS target's or `quic_settings`' `certificate_source`) renders
// IdentityChoice, which edits `cert` and `key` with it, so those two don't render on their own.
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { knownKeys, sourceKey, withKey, type Obj } from '../../forms/field-shape'
import { splitKnown } from '../../forms/entry-yaml'
import type { FieldSpec } from '../../forms/registry'
import { propertiesOf, type Schema } from '../../lib/schema-walk'
import IdentityChoice from './IdentityChoice.vue'
import OtherFields from './OtherFields.vue'
import SchemaField from './SchemaField.vue'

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
}>()
const emit = defineEmits<{ update: [Obj]; generated: [key: string, out: Record<string, string>] }>()
const { t } = useI18n()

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
    <details class="more" :open="moreOpen" @toggle="moreOpen = ($event.target as HTMLDetailsElement).open">
      <summary class="more-summary">{{ t('forms.more') }}</summary>
      <div class="more-body">
        <template v-for="row in moreRows" :key="row.spec.key">
          <slot v-if="row.custom" :name="`field-${row.spec.key}`" :field-key="row.key" />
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
      </div>
    </details>
  </div>
</template>

<style scoped>
.field-group {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  min-width: 0;
}

.more {
  min-width: 0;
  border-top: 1px solid var(--border);
  padding-top: 4px;
}

.more-summary {
  display: flex;
  align-items: center;
  min-height: 40px;
  font-size: 0.82rem;
  font-weight: 500;
  color: var(--text-secondary);
  cursor: pointer;
}

/* The marker the flex summary lost: a chevron that turns down when open. */
.more-summary::before {
  content: '';
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  margin: 0 10px 0 2px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  transition: transform 0.2s;
}

.more[open] > .more-summary::before {
  transform: rotate(45deg);
}

@media (prefers-reduced-motion: reduce) {
  .more-summary::before {
    transition: none;
  }
}

.more-summary:hover {
  color: var(--text-primary);
}

.more-summary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}

.more-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  padding-top: 12px;
}

@media (max-width: 768px), (pointer: coarse) {
  .more-summary {
    min-height: 44px;
  }
}
</style>
