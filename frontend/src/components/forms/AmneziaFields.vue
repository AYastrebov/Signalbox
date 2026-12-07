<script setup lang="ts">
// The values of a WireGuard listener's or exit's `amnezia` block (specs/32-amneziawg.md, stage 1),
// inside its switch (SubgroupField). A listener makes its values here: a version and Generate,
// and the values themselves wait behind a disclosure, since nobody should have to read them. An
// exit copies a server's, so its fields are open. What the values amount to, and a warning for a
// set that connects but runs badly, show above them.
import { computed, shallowRef, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { amneziaVersion, amneziaWarnings } from '../../forms/amnezia'
import { splitKnown } from '../../forms/entry-yaml'
import { knownKeys, withKey, type Obj } from '../../forms/field-shape'
import { AMNEZIA_FIELDS, AMNEZIA_GROUPS } from '../../forms/registry'
import { propertiesOf, type Schema } from '../../lib/schema-walk'
import type { AmneziaVersion } from '../../types/hub'
import { pathOf } from './context'
import FieldShell from './FieldShell.vue'
import GenerateButton from './GenerateButton.vue'
import MoreOptions from './MoreOptions.vue'
import OtherFields from './OtherFields.vue'
import SchemaField from './SchemaField.vue'

const props = defineProps<{
  value: Obj
  /** The schema parts of the block (schema-walk's expand). */
  parts: Schema[]
  segments: string[]
  /** On a listener, which makes its own values; an exit takes a server's. */
  server: boolean
}>()
const emit = defineEmits<{ update: [Obj] }>()
const { t } = useI18n()
const uid = useId()

const VERSIONS: AmneziaVersion[] = ['2.0', '3.1']
const schemas = computed(() => propertiesOf(props.parts))
const current = computed(() => amneziaVersion(props.value))
const warnings = computed(() => amneziaWarnings(props.value, props.server))
const split = computed(() => splitKnown(props.value, knownKeys(props.value, AMNEZIA_FIELDS)))
const owned = AMNEZIA_FIELDS.map((f) => f.key)

// The version to generate starts as the one in use.
const version = shallowRef<AmneziaVersion>(current.value && current.value !== '2.0' ? '3.1' : '2.0')
const open = shallowRef(!props.server || Object.keys(split.value.other).length > 0)
const path = pathOf(props.segments)
</script>

<template>
  <div class="amnezia">
    <FieldShell v-if="server" :path="`${path}.(version)`" :label="t('forms.amnezia.version')" :help="t(`forms.amnezia.versionHelp.${version === '2.0' ? 'v2' : 'v3'}`)" :problems="[]" :submitted="false">
      <template #default="{ id, describedby }">
        <div class="form-row">
          <select :id="id" v-model="version" class="form-input" :aria-describedby="describedby" data-amnezia-version>
            <option v-for="v in VERSIONS" :key="v" :value="v">{{ `AmneziaWG ${v}` }}</option>
          </select>
          <GenerateButton
            kind="amnezia-params"
            :version="version"
            :label="t('forms.amnezia.values')"
            :replaces="current !== null"
            @block="emit('update', $event)"
          />
        </div>
      </template>
    </FieldShell>

    <p class="amnezia-state" aria-live="polite" data-amnezia-state>{{ current ? t('forms.amnezia.inUse', { version: current }) : '' }}</p>
    <p v-for="w in warnings" :key="w" class="amnezia-warning" data-warning>{{ t(w) }}</p>

    <MoreOptions v-model:open="open" :label="t('forms.amnezia.values')" data-amnezia-values>
      <section v-for="g in AMNEZIA_GROUPS" :key="g.id" class="amnezia-group" role="group" :aria-labelledby="`${uid}-${g.id}`">
        <h4 :id="`${uid}-${g.id}`" class="amnezia-title">{{ t(`forms.amnezia.group.${g.id}`) }}</h4>
        <p class="amnezia-help">{{ t(`forms.amnezia.groupHelp.${g.id}`) }}</p>
        <div class="amnezia-grid" :class="{ 'amnezia-grid--wide': g.id === 'signatures' }">
          <SchemaField
            v-for="f in g.fields"
            :key="f.key"
            :spec="f"
            :schemas="schemas.get(f.key) ?? []"
            :value="value[f.key]"
            :required="false"
            :segments="[...segments, f.key]"
            :siblings="value"
            @update="emit('update', withKey(value, f.key, $event))"
          />
        </div>
      </section>
      <OtherFields v-if="Object.keys(split.other).length" :known="split.known" :other="split.other" :owned="owned" :segments="segments" name="amnezia" @update="emit('update', $event)" />
    </MoreOptions>
  </div>
</template>

<style scoped>
.amnezia {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

.amnezia-state {
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.amnezia-state:empty {
  position: absolute;
}

.amnezia-warning {
  font-size: 0.78rem;
  line-height: 1.4;
  color: var(--warning);
}

.amnezia-group {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}

.amnezia-title {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-primary);
}

.amnezia-help {
  margin-top: -8px;
  font-size: 0.75rem;
  line-height: 1.45;
  color: var(--text-muted);
}

/* Short values side by side while each keeps room; a phone shows one per line. */
.amnezia-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(15rem, 100%), 1fr));
  gap: 14px;
  align-items: start;
}

.amnezia-grid--wide {
  grid-template-columns: minmax(0, 1fr);
}
</style>
