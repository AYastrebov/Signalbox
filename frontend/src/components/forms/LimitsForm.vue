<script setup lang="ts">
// A `{global_settings: {…}}` entry's form (specs/27-protocol-forms.md, "Stage 4", Global; spec 28):
// the admission caps and the reload drain time first, the QUIC sizes under More options, every
// key a LimitField (`GlobalLimits`, src/config/types/global.rs:46-150 at v0.3.7). An entry written
// `global_limits`, the old name shoes 0.3.7 still reads, opens here too, and the first edit writes
// it as `global_settings` (withCurrentKeys). With no value the entry is all defaults
// (groups.rs:712-730) and opens as an empty form; the first edit writes a mapping. Keys shoes
// doesn't know (it denies them) sit in Other fields, flagged. 0.3.7's other settings (`ntp`,
// `rule_cache_dir`, `default_dns`) come with spec 28's stage B.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { globalSettingsOf, withCurrentKeys } from '../../forms/entry-kinds'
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

const KEY = 'global_settings'
const KEYS = GLOBAL_LIMIT_FIELDS.map((f) => f.key)
const limits = computed<Obj>(() => {
  const v = globalSettingsOf(props.value)
  return isObj(v) ? v : {}
})
const limitParts = computed(() => (propertiesOf(props.parts).get(KEY) ?? []).flatMap((s) => expand(s, siblingsOf(limits.value), form.root)))
const specOf = (key: string) => GLOBAL_LIMIT_FIELDS.find((f) => f.key === key)!
const write = (next: Obj) => emit('update', withKey(withCurrentKeys(props.value), KEY, next))
</script>

<template>
  <p class="limits-intro">{{ t('forms.limits.intro') }}</p>
  <FieldGroup
    :value="limits"
    :fields="GLOBAL_LIMIT_FIELDS"
    :parts="limitParts"
    :segments="[KEY]"
    :name="KEY"
    :custom="KEYS"
    @update="write($event)"
  >
    <template v-for="key in KEYS" :key="key" #[`field-${key}`]="{ fieldKey }">
      <LimitField :spec="specOf(key)" :value="limits[fieldKey]" :segments="[KEY, fieldKey]" @update="write(withKey(limits, fieldKey, $event))" />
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
