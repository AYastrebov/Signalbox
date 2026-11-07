<script setup lang="ts">
// One `global_limits` key (specs/27-protocol-forms.md, "Stage 4", Global): a count, seconds, or
// a size shown in KiB or MiB and written in bytes. An empty field writes no key, which is
// shoes' default: unlimited for the admission caps and `quic_memory_bytes`, the shown size for
// the QUIC windows and buffers (src/config/types/global.rs:6-110 at v0.3.6). The default sits in
// the field as its placeholder. 0 is written as typed, and the field rules refuse it for a cap
// ("omit it for unlimited", global.rs:63-67).
//
// The size's unit starts from the value (MiB for a whole number of MiB, else KiB) and the
// operator can switch it: the size stays, the number is shown in the new unit.
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { LimitField } from '../../forms/registry/types'
import { inUnit, startUnit, UNIT_BYTES, type SizeUnit } from '../global/global-info'
import { useProblems } from './context'
import FieldShell from './FieldShell.vue'

const props = defineProps<{ spec: LimitField; value: unknown; segments: string[] }>()
const emit = defineEmits<{ update: [unknown] }>()
const { t } = useI18n()

const bytes = computed(() => props.spec.unit === 'bytes')
const label = computed(() => t(props.spec.labelKey))
const path = computed(() => props.segments.join('.'))
const problems = useProblems(() => path.value)

const unit = shallowRef<SizeUnit>(startUnit(props.spec, props.value))
const display = (v: unknown) => (v === undefined || v === null ? '' : typeof v === 'number' && bytes.value ? inUnit(v, unit.value) : String(v))
const text = shallowRef(display(props.value))

// The value written last: an echo of it keeps the operator's text ("4.0" stays "4.0").
let written: unknown = props.value
watch(
  () => props.value,
  (v) => {
    if (v === written) return
    written = v
    if (typeof v === 'number' && v > 0 && bytes.value) unit.value = startUnit(props.spec, v)
    text.value = display(v)
  },
)

const NUMBER = /^\d+(\.\d+)?$/

function onInput(raw: string) {
  text.value = raw
  const s = raw.trim().replace(',', '.')
  let out: unknown
  if (s === '') out = undefined
  else if (NUMBER.test(s)) out = bytes.value ? Math.round(Number(s) * UNIT_BYTES[unit.value]) : Number(s)
  // Not a number: keep the text, and let the schema check say so.
  else out = raw
  written = out
  emit('update', out)
}

function onUnit(next: SizeUnit) {
  unit.value = next
  if (typeof props.value === 'number') text.value = inUnit(props.value, next)
}

const placeholder = computed(() => {
  const d = props.spec.default
  if (d === undefined) return t('forms.limits.unlimited')
  return bytes.value ? inUnit(d, unit.value) : String(d)
})
</script>

<template>
  <FieldShell
    :path="path"
    :label="label"
    :help="spec.helpKey ? t(spec.helpKey) : undefined"
    :problems="problems.shown()"
    :submitted="problems.submitted.value"
    @touch="problems.touch()"
  >
    <template #default="{ id, describedby, invalid }">
      <div class="form-row limit-row">
        <input
          :id="id"
          class="form-input"
          type="text"
          :inputmode="bytes ? 'decimal' : 'numeric'"
          :value="text"
          :placeholder="placeholder"
          :aria-describedby="describedby"
          :aria-invalid="invalid"
          autocomplete="off"
          @input="onInput(($event.target as HTMLInputElement).value)"
        />
        <select
          v-if="bytes"
          class="form-input limit-unit"
          :value="unit"
          :aria-label="t('forms.limits.unitLabel', { field: label })"
          @change="onUnit(($event.target as HTMLSelectElement).value as SizeUnit)"
        >
          <option value="kib">{{ t('units.kib') }}</option>
          <option value="mib">{{ t('units.mib') }}</option>
        </select>
        <span v-else-if="spec.unit === 'seconds'" class="limit-suffix">{{ t('forms.limits.seconds') }}</span>
      </div>
    </template>
  </FieldShell>
</template>

<style scoped>
.limit-row {
  align-items: center;
  flex-wrap: nowrap;
}

/* The unit keeps its width; the number takes the rest, at 375 px too. */
.form-row.limit-row > .form-input.limit-unit {
  flex: 0 0 auto;
  width: auto;
  min-width: 5.5rem;
}

.limit-suffix {
  flex: none;
  font-size: 0.82rem;
  color: var(--text-secondary);
}
</style>
