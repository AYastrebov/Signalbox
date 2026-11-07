<script setup lang="ts">
// A `{global_limits: {…}}` entry's form (specs/27-protocol-forms.md, "Stage 4", Global): the
// admission caps and the reload drain time first, the QUIC sizes under More options, every key
// a LimitField (`GlobalLimits`, src/config/types/global.rs:6-110 at v0.3.6). `global_limits:`
// with no value is all defaults (groups.rs:686) and opens as an empty form; the first edit
// writes a mapping. Keys shoes doesn't know (it denies them) sit in Other fields, flagged.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj, siblingsOf, withKey, type Obj } from '../../forms/field-shape'
import { GLOBAL_LIMIT_FIELDS } from '../../forms/registry'
import { expand, propertiesOf, type Schema } from '../../lib/schema-walk'
import { useForm } from './context'
import FieldGroup from './FieldGroup.vue'
import LimitField from './LimitField.vue'

const props = defineProps<{ value: Obj; parts: Schema[] }>()
const emit = defineEmits<{ update: [Obj] }>()
const { t } = useI18n()
const form = useForm()

const KEYS = GLOBAL_LIMIT_FIELDS.map((f) => f.key)
const limits = computed<Obj>(() => (isObj(props.value.global_limits) ? props.value.global_limits : {}))
const limitParts = computed(() => (propertiesOf(props.parts).get('global_limits') ?? []).flatMap((s) => expand(s, siblingsOf(limits.value), form.root)))
const specOf = (key: string) => GLOBAL_LIMIT_FIELDS.find((f) => f.key === key)!
</script>

<template>
  <p class="limits-intro">{{ t('forms.limits.intro') }}</p>
  <FieldGroup
    :value="limits"
    :fields="GLOBAL_LIMIT_FIELDS"
    :parts="limitParts"
    :segments="['global_limits']"
    name="global_limits"
    :custom="KEYS"
    @update="emit('update', withKey(value, 'global_limits', $event))"
  >
    <template v-for="key in KEYS" :key="key" #[`field-${key}`]="{ fieldKey }">
      <LimitField :spec="specOf(key)" :value="limits[fieldKey]" :segments="['global_limits', fieldKey]" @update="emit('update', withKey(value, 'global_limits', withKey(limits, fieldKey, $event)))" />
    </template>
  </FieldGroup>
</template>

<style scoped>
.limits-intro {
  font-size: 0.82rem;
  line-height: 1.5;
  color: var(--text-secondary);
}
</style>
