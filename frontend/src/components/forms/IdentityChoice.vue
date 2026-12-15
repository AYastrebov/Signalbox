<script setup lang="ts">
// A TLS target's or a server `quic_settings`' identity (specs/27-protocol-forms.md, "Stage 4",
// the certificate picker): a certificate source, or a certificate and its key. shoes refuses a
// source with `cert`/`key`, and one of `cert` and `key` alone (certificates/mod.rs:720-769 at
// v0.3.7), so a switch takes the other mode's keys out of the entry and holds them in memory:
// switching back brings them back. A fresh pair starts as two empty strings and a cleared one
// stays empty, so the form never writes one without the other.
//
// An entry that came with both (adopted, or edited as YAML) keeps both, shown as they are under
// a third mode, Both, flagged by the field rules; nothing is dropped until the operator picks.
// With no identity yet (a preset), it opens on the source picker when a source exists.
// The problems on the identity as a whole (`<base>.certificate_source`: missing, both, an
// unknown source, a server name outside an ACME source's domains) show on the picker in source
// mode and on the mode otherwise.
import { getActivePinia } from 'pinia'
import { computed, onMounted, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { withKey, type Obj } from '../../forms/field-shape'
import type { FieldSpec } from '../../forms/registry'
import { propertiesOf, type Schema } from '../../lib/schema-walk'
import { loadCertificates, ofSource } from '../../lib/certificates'
import { useSessionStore } from '../../stores/session'
import { validityShort } from '../certificates/validity'
import { pathOf, useForm, useProblems } from './context'
import FieldShell from './FieldShell.vue'
import SchemaField from './SchemaField.vue'

type Mode = 'source' | 'files' | 'both'

const props = defineProps<{
  /** The TLS target or `quic_settings` mapping. */
  value: Obj
  /** Its field group's fields: the `cert` and `key` specs come from there. */
  fields: FieldSpec[]
  /** Its schema parts (schema-walk's expand). */
  parts: Schema[]
  segments: string[]
}>()
const emit = defineEmits<{ update: [Obj] }>()
const { t } = useI18n()
const form = useForm()
// The sources live on the Certificates page, when the hub offers it (a form mounted on its own has no session).
const features = getActivePinia() ? useSessionStore().features : []
const certificatesPage = features.includes('forms-certificates')
// Until when each source's certificate is valid (spec 36), beside its name.
const dated = features.includes('certificate-status')
onMounted(() => dated && void loadCertificates())

const PAIR = ['cert', 'key'] as const
const has = (k: string) => Object.hasOwn(props.value, k)
const sources = computed(() => form.certificateSources ?? new Map<string, Obj>())
const chosen = shallowRef<Mode | null>(null)
const mode = computed<Mode>(() => {
  const source = has('certificate_source')
  const pair = PAIR.some(has)
  if (source && pair) return 'both'
  if (source) return 'source'
  if (pair) return 'files'
  return chosen.value ?? (sources.value.size ? 'source' : 'files')
})

/** What a switch took out of the entry, by key: session memory only. */
const memory = new Map<string, unknown>()
function pick(next: Mode) {
  if (next === mode.value || next === 'both') return
  chosen.value = next
  let out = props.value
  if (next === 'source') {
    for (const k of PAIR) {
      if (has(k)) memory.set(k, props.value[k])
      out = withKey(out, k, undefined)
    }
    if (!has('certificate_source') && memory.has('certificate_source')) out = withKey(out, 'certificate_source', memory.get('certificate_source'))
  } else {
    if (has('certificate_source')) memory.set('certificate_source', props.value.certificate_source)
    out = withKey(out, 'certificate_source', undefined)
    for (const k of PAIR) if (!has(k)) out = withKey(out, k, memory.get(k) ?? '')
  }
  emit('update', out)
}

const sourceValue = computed(() => (typeof props.value.certificate_source === 'string' ? props.value.certificate_source : ''))
const sourceNames = computed(() => {
  const names = [...sources.value.keys()]
  return sourceValue.value && !names.includes(sourceValue.value) ? [...names, sourceValue.value] : names
})
function sourceLabel(name: string): string {
  const certificate = dated ? ofSource(name) : undefined
  return certificate ? `${sourceKind(name)} · ${validityShort(certificate)}` : sourceKind(name)
}
function sourceKind(name: string): string {
  const s = sources.value.get(name)
  if (!s) return t('forms.identity.unknown', { name })
  if (s.type === 'acme') {
    const domains = Array.isArray(s.domains) ? s.domains.filter((d) => typeof d === 'string' && d).join(', ') : ''
    return domains ? t('forms.identity.acmeOption', { name, domains }) : t('forms.identity.acmeBare', { name })
  }
  return t('forms.identity.filesOption', { name })
}
function setSource(name: string) {
  emit('update', withKey(props.value, 'certificate_source', name || undefined))
}

const certPath = computed(() => pathOf([...props.segments, 'certificate_source']))
/** The source picker shows the identity's problems; without it (another mode, or no source to pick), the mode does. */
const onPicker = computed(() => mode.value === 'source' && sourceNames.value.length > 0)
const modeProblems = useProblems(() => (onPicker.value ? [] : certPath.value))
const sourceProblems = useProblems(() => (onPicker.value ? certPath.value : []))

const schemaProps = computed(() => propertiesOf(props.parts))
const pairSpecs = computed(() => PAIR.map((k) => props.fields.find((f) => f.key === k)).filter((f): f is FieldSpec => !!f))
const setPair = (key: string, v: unknown) => emit('update', withKey(props.value, key, v ?? ''))
</script>

<template>
  <fieldset class="identity" data-identity>
    <legend class="identity-title">{{ t('forms.identity.legend') }}</legend>
    <FieldShell
      :path="onPicker ? '' : certPath"
      :label="t('forms.identity.mode')"
      :help="t(`forms.identity.${mode}Help`)"
      :problems="modeProblems.shown()"
      :submitted="modeProblems.submitted.value"
      @touch="modeProblems.touch()"
    >
      <template #default="{ id, describedby, invalid }">
        <select
          :id="id"
          class="form-input"
          data-identity-mode
          :value="mode"
          :aria-describedby="describedby"
          :aria-invalid="invalid"
          @change="pick(($event.target as HTMLSelectElement).value as Mode)"
        >
          <option value="source">{{ t('forms.identity.source') }}</option>
          <option value="files">{{ t('forms.identity.files') }}</option>
          <option v-if="mode === 'both'" value="both">{{ t('forms.identity.both') }}</option>
        </select>
      </template>
    </FieldShell>

    <template v-if="mode === 'source' || mode === 'both'">
      <FieldShell
        v-if="sourceNames.length"
        :path="onPicker ? certPath : ''"
        :label="t('forms.field.certificateSource')"
        :help="t('forms.help.certificateSource')"
        :problems="sourceProblems.shown()"
        :submitted="sourceProblems.submitted.value"
        @touch="sourceProblems.touch()"
      >
        <template #default="{ id, describedby, invalid }">
          <select
            :id="id"
            class="form-input"
            data-identity-source
            :value="sourceValue"
            :aria-describedby="describedby"
            :aria-invalid="invalid"
            @change="setSource(($event.target as HTMLSelectElement).value)"
          >
            <option value="">{{ t('forms.identity.pick') }}</option>
            <option v-for="n in sourceNames" :key="n" :value="n">{{ sourceLabel(n) }}</option>
          </select>
        </template>
      </FieldShell>
      <p v-else class="identity-note" data-identity-none>{{ t('forms.identity.noSources') }}</p>
      <p v-if="certificatesPage" class="identity-manage">
        <RouterLink :to="{ name: 'certificates' }" class="identity-link touch-target" data-identity-manage>{{ t('forms.identity.manage') }}</RouterLink>
      </p>
    </template>

    <template v-if="mode === 'files' || mode === 'both'">
      <SchemaField
        v-for="spec in pairSpecs"
        :key="spec.key"
        :spec="spec"
        :schemas="schemaProps.get(spec.key) ?? []"
        :value="value[spec.key]"
        :required="true"
        :segments="[...segments, spec.key]"
        :siblings="value"
        @update="setPair(spec.key, $event)"
      />
    </template>
  </fieldset>
</template>

<style scoped>
.identity {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
  margin: 0;
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.identity-title {
  padding: 0 6px;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.identity-note {
  margin: 0;
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.identity-manage {
  margin: -6px 0 0;
  font-size: 0.8rem;
}

.identity-link {
  color: var(--accent);
  text-decoration: none;
}

.identity-link:hover {
  text-decoration: underline;
}

@media (max-width: 480px) {
  .identity {
    padding: 12px;
  }
}
</style>
