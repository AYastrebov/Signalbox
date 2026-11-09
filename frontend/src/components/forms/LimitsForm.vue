<script setup lang="ts">
// A `{global_settings: {…}}` entry's form (specs/27-protocol-forms.md, "Stage 4", Global; spec 28):
// the admission caps and the reload drain time first, the QUIC sizes under More options, every
// key a LimitField (`GlobalLimits`, src/config/types/global.rs:46-150 at v0.3.7). An entry written
// `global_limits`, the old name shoes 0.3.7 still reads, opens here too, and the first edit writes
// it as `global_settings` (withCurrentKeys). With no value the entry is all defaults
// (groups.rs:712-730) and opens as an empty form; the first edit writes a mapping. Keys shoes
// doesn't know (it denies them) sit in Other fields, flagged. Under More options, before the
// QUIC sizes: the rule cache directory (RuleCacheDirField) and the NTP server, a group switched
// on and off (spec 28 B3), and before them the default DNS (B4): the listener's DNS choice
// (RouteChoice) where no key is "no default".
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { globalSettingsOf, withCurrentKeys } from '../../forms/entry-kinds'
import { isObj, siblingsOf, withKey, type Obj } from '../../forms/field-shape'
import { GLOBAL_LIMIT_FIELDS, GLOBAL_SETTINGS_FIELDS } from '../../forms/registry'
import { expand, propertiesOf, type Schema } from '../../lib/schema-walk'
import { useForm } from './context'
import FieldGroup from './FieldGroup.vue'
import LimitField from './LimitField.vue'
import RouteChoice from './RouteChoice.vue'
import RuleCacheDirField from './RuleCacheDirField.vue'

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
const cacheDirSpec = GLOBAL_SETTINGS_FIELDS.find((f) => f.key === 'rule_cache_dir')!
const dnsSpec = GLOBAL_SETTINGS_FIELDS.find((f) => f.key === 'default_dns')!
const dnsSchemas = computed(() => propertiesOf(limitParts.value).get('default_dns') ?? [])
const write = (next: Obj) => emit('update', withKey(withCurrentKeys(props.value), KEY, next))
</script>

<template>
  <p class="limits-intro">{{ t('forms.limits.intro') }}</p>
  <FieldGroup
    :value="limits"
    :fields="GLOBAL_SETTINGS_FIELDS"
    :parts="limitParts"
    :segments="[KEY]"
    :name="KEY"
    :custom="[...KEYS, 'rule_cache_dir', 'default_dns']"
    @update="write($event)"
  >
    <template v-for="key in KEYS" :key="key" #[`field-${key}`]="{ fieldKey }">
      <LimitField :spec="specOf(key)" :value="limits[fieldKey]" :segments="[KEY, fieldKey]" @update="write(withKey(limits, fieldKey, $event))" />
    </template>
    <template #field-default_dns="{ fieldKey }">
      <RouteChoice
        kind="dns"
        global
        :spec="dnsSpec"
        :field-key="fieldKey"
        :value="limits[fieldKey]"
        :schemas="dnsSchemas"
        :siblings="limits"
        :segments="[KEY, fieldKey]"
        @update="write(withKey(limits, fieldKey, $event))"
      />
    </template>
    <template #field-rule_cache_dir="{ fieldKey }">
      <RuleCacheDirField :spec="cacheDirSpec" :value="limits[fieldKey]" :segments="[KEY, fieldKey]" @update="write(withKey(limits, fieldKey, $event))" />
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
