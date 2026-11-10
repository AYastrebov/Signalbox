<script setup lang="ts">
// One rule-set source (`RuleSource`, src/rule_set/mod.rs:43-61 at v0.3.7): a file's path, written
// as a plain string, or `{path, format, behavior, code, attributes}`; or a remote list (spec 28
// B11), `{url, download, update_interval}` with the same format keys, read from the URL's path.
// A string stays a string until an option is set. The format is Detect (no key) or one of RULE_SOURCE_FORMATS; `behavior`
// shows for the Mihomo formats, `code` for DAT and `attributes` for geosite only
// (mod.rs:798-863, rule_set/geodata.rs:106). A key the new format refuses waits in the card's
// memory and comes back when a format takes it again. A relative path starts from the
// directory of the file that declares it (mod.rs:571-594): for a panel row, the hub's config dir.
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj, siblingsOf, withKey, type Obj } from '../../forms/field-shape'
import { REMOTE_SOURCE_FIELDS, RULE_FORMAT_DETECT_KEY, RULE_SOURCE_FIELDS, RULE_SOURCE_FORMATS } from '../../forms/registry'
import { isRemoteSource, sourceFileName } from '../../forms/routing-rules'
import type { RuleSourceFormat } from '../../forms/registry/types'
import { expand } from '../../lib/schema-walk'
import { resolvedPath } from '../../lib/paths'
import { pathOf, useForm, useProblems } from './context'
import FieldGroup from './FieldGroup.vue'
import FieldShell from './FieldShell.vue'

const props = defineProps<{
  value: unknown
  /** The path to the source (a group item, or a rule's condition). */
  segments: string[]
}>()
const emit = defineEmits<{ update: [unknown] }>()
const { t } = useI18n()
const form = useForm()
const uid = useId()

const plain = computed(() => typeof props.value === 'string')
const view = computed<Obj>(() => (typeof props.value === 'string' ? { path: props.value } : isObj(props.value) ? props.value : { path: '' }))
const remote = computed(() => isRemoteSource(view.value))
const file = computed(() => (typeof view.value.path === 'string' ? view.value.path : ''))
/** The name the format is detected from: the file's, or the URL's path. */
const ext = computed(() => /\.([^./\\]+)$/.exec(sourceFileName(view.value))?.[1].toLowerCase() ?? '')
const written = computed(() => (typeof view.value.format === 'string' ? view.value.format : ''))
const formatOf = (name: string) => RULE_SOURCE_FORMATS.find((f) => f.format === name)
/** The format by the extension, when none is written (mod.rs:93-116; a .dat never detects). */
const detected = computed(() => (written.value ? undefined : RULE_SOURCE_FORMATS.find((f) => f.extensions.includes(ext.value))))
const effective = computed(() => formatOf(written.value) ?? detected.value)
const has = (k: string) => Object.hasOwn(view.value, k)

const ALL_BEHAVIORS = ['domain', 'ipcidr', 'classical'] as const
const showBehavior = computed(() => (effective.value ? effective.value.behavior !== 'none' : false) || has('behavior'))
const behaviors = computed<readonly string[]>(() => effective.value?.behaviors ?? ALL_BEHAVIORS)
const behaviorValue = computed(() => (typeof view.value.behavior === 'string' ? view.value.behavior : ''))
const behaviorChoices = computed(() => (behaviorValue.value && !behaviors.value.includes(behaviorValue.value) ? [...behaviors.value, behaviorValue.value] : behaviors.value))
// Code and attributes show for the formats that take them, and wherever they're set already.
const skip = computed(() => {
  const f = effective.value
  const out: string[] = []
  if (!(f?.code ?? false) && !has('code')) out.push('code')
  if (!(f?.attributes ?? false) && !has('attributes')) out.push('attributes')
  return out
})

const parts = computed(() => expand({ $ref: '#/$defs/ruleSource' }, siblingsOf(view.value), form.root))
const base = computed(() => pathOf(props.segments))
const at = (k: string) => (plain.value ? base.value : `${base.value}.${k}`)
// A string's problems all sit on the string itself, so its path field shows them.
const pathProblems = useProblems(() => at('path'))
const formatProblems = useProblems(() => (plain.value ? [] : at('format')))
const behaviorProblems = useProblems(() => (plain.value || !showBehavior.value ? [] : at('behavior')))

/** The path the file resolves to, when it is relative and the config dir is known. */
const resolved = computed(() => resolvedPath(file.value, form.dirs))
const resolvedId = `${uid}-resolved`

/** A source with nothing but its path is written as the plain string it came as. */
function write(next: Obj) {
  const keys = Object.keys(next)
  emit('update', plain.value && keys.length === 1 && keys[0] === 'path' ? next.path : next)
}

const memory = new Map<string, unknown>()
/** The keys a format refuses (mod.rs:256-310, mrs.rs:47-56). */
function refuses(f: RuleSourceFormat | undefined, key: string, v: unknown): boolean {
  if (!f) return false
  if (key === 'behavior') return f.behavior === 'none' || (!!f.behaviors && typeof v === 'string' && !f.behaviors.includes(v as 'domain'))
  if (key === 'code') return !f.code
  if (key === 'attributes') return !f.attributes
  return false
}
function onFormat(name: string) {
  let next = withKey(view.value, 'format', name || undefined)
  const f = name ? formatOf(name) : RULE_SOURCE_FORMATS.find((x) => x.extensions.includes(ext.value))
  for (const key of ['behavior', 'code', 'attributes']) {
    if (Object.hasOwn(next, key) && refuses(f, key, next[key])) {
      memory.set(key, next[key])
      next = withKey(next, key, undefined)
    } else if (!Object.hasOwn(next, key) && memory.has(key) && !refuses(f, key, memory.get(key))) {
      next = withKey(next, key, memory.get(key))
      memory.delete(key)
    }
  }
  write(next)
}
const formatHelp = computed(() =>
  !written.value && detected.value ? t('forms.ruleSource.detected', { format: t(detected.value.labelKey) }) : t('forms.help.sourceFormat'),
)
</script>

<template>
  <FieldGroup
    :value="view"
    :fields="remote ? REMOTE_SOURCE_FIELDS : RULE_SOURCE_FIELDS"
    :parts="parts"
    :segments="segments"
    :name="`source-${base}`"
    :custom="['path', 'format', 'behavior']"
    :skip="skip"
    @update="write"
  >
    <template #field-path>
      <FieldShell
        :path="at('path')"
        :label="t('forms.field.sourcePath')"
        :help="t('forms.help.sourcePath')"
        :problems="pathProblems.shown()"
        :submitted="pathProblems.submitted.value"
        @touch="pathProblems.touch()"
      >
        <template #default="{ id, describedby, invalid }">
          <input
            :id="id"
            class="form-input"
            data-source-path
            :value="file"
            autocapitalize="off"
            spellcheck="false"
            :aria-describedby="[describedby, resolved ? resolvedId : ''].filter(Boolean).join(' ') || undefined"
            :aria-invalid="invalid"
            @input="write(withKey(view, 'path', ($event.target as HTMLInputElement).value))"
          />
          <p v-if="resolved" :id="resolvedId" class="source-resolved" data-source-resolved>{{ t('forms.ruleSource.resolved', { path: resolved }) }}</p>
        </template>
      </FieldShell>
    </template>
    <template #field-format>
      <FieldShell
        :path="plain ? `${base}.format` : at('format')"
        :label="t('forms.field.sourceFormat')"
        :help="formatHelp"
        :problems="formatProblems.shown()"
        :submitted="formatProblems.submitted.value"
        @touch="formatProblems.touch()"
      >
        <template #default="{ id, describedby, invalid }">
          <select :id="id" class="form-input" data-source-format :value="written" :aria-describedby="describedby" :aria-invalid="invalid" @change="onFormat(($event.target as HTMLSelectElement).value)">
            <option value="">{{ t(RULE_FORMAT_DETECT_KEY) }}</option>
            <option v-for="f in RULE_SOURCE_FORMATS" :key="f.format" :value="f.format">{{ t(f.labelKey) }}</option>
            <option v-if="written && !formatOf(written)" :value="written">{{ written }}</option>
          </select>
        </template>
      </FieldShell>
    </template>
    <template #field-behavior>
      <FieldShell
        v-if="showBehavior"
        :path="at('behavior')"
        :label="t('forms.field.sourceBehavior')"
        :help="t('forms.help.sourceBehavior')"
        :problems="behaviorProblems.shown()"
        :submitted="behaviorProblems.submitted.value"
        @touch="behaviorProblems.touch()"
      >
        <template #default="{ id, describedby, invalid }">
          <select
            :id="id"
            class="form-input"
            data-source-behavior
            :value="behaviorValue"
            :aria-describedby="describedby"
            :aria-invalid="invalid"
            @change="write(withKey(view, 'behavior', ($event.target as HTMLSelectElement).value || undefined))"
          >
            <option value="">{{ t('forms.ruleSource.behaviorUnset') }}</option>
            <option v-for="b in behaviorChoices" :key="b" :value="b">{{ b }}</option>
          </select>
        </template>
      </FieldShell>
    </template>
  </FieldGroup>
</template>

<style scoped>
.source-resolved {
  font-family: var(--font-mono);
  font-size: 0.75rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}
</style>
