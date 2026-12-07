<script setup lang="ts">
// One field, rendered from its JSON Schema: string → text, integer → number, boolean → switch,
// enum → select, string-or-list → a list of strings, anything else → a small YAML block. The
// overlay's widget refines it (secret, generate, certificate). `undefined` means "not set":
// the key is removed.
import { computed, shallowRef, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { EntryYamlError, entryToYaml, parseEntryYaml } from '../../forms/entry-yaml'
import { copyText } from '../../lib/clipboard'
import { shapeOf, type Obj } from '../../forms/field-shape'
import type { FieldSpec } from '../../forms/registry'
import type { Schema } from '../../lib/schema-walk'
import type { GenerateKind } from '../../types/hub'
import { pathOf, useForm, useProblems } from './context'
import CertificateField from './CertificateField.vue'
import FieldShell from './FieldShell.vue'
import GenerateButton from './GenerateButton.vue'
import { pemFits } from '../certificates/certificate-info'

const props = defineProps<{
  spec: FieldSpec
  schemas: Schema[]
  value: unknown
  required: boolean
  segments: string[]
  /** The mapping the field sits in, for generators that need a sibling (the cipher). */
  siblings: Obj
  locked?: boolean
}>()
const emit = defineEmits<{ update: [unknown]; generated: [Record<string, string>] }>()

const { t, te } = useI18n()
const form = useForm()
const id = useId()
const shape = computed(() => shapeOf(props.schemas, form.root, props.spec.widget))
const path = computed(() => pathOf(props.segments))
const deep = shape.value.kind === 'yaml' || shape.value.kind.endsWith('-list')
const problems = useProblems(() => path.value, deep)

const label = computed(() => t(props.spec.labelKey))
const help = computed(() => (props.spec.helpKey && te(props.spec.helpKey) ? t(props.spec.helpKey) : undefined))

// What each generator's answer fills, and the half it shows for the operator to hand out.
const FILLS: Record<GenerateKind, string> = {
  'reality-keypair': 'private_key',
  'reality-public-key': 'public_key',
  'reality-mldsa65-keypair': 'private_key',
  'ss2022-password': 'password',
  uuid: 'uuid',
  'vless-encryption': 'decryption',
  'wireguard-keypair': 'private_key',
  'wireguard-public-key': 'public_key',
  'short-id': 'short_id',
}
// WireGuard's and Reality's public keys are shown by PublicKey.vue next to the field instead,
// since they can be derived again from the stored private key.
const COMPANION: Partial<Record<GenerateKind, string>> = {
  'reality-mldsa65-keypair': 'public_key',
  'vless-encryption': 'encryption',
}
// `vless-encryption` too: the server's `decryption` string embeds its private key.
const SECRET_KINDS = new Set<GenerateKind>(['reality-keypair', 'reality-mldsa65-keypair', 'ss2022-password', 'wireguard-keypair', 'vless-encryption'])

const kind = computed(() => (props.spec.widget === 'generate' ? props.spec.generate : undefined))
const masked = computed(() => props.spec.widget === 'secret' || props.spec.widget === 'masked' || (!!kind.value && SECRET_KINDS.has(kind.value)))
const revealed = shallowRef(false)
const companion = shallowRef<string | null>(null)
const companionCopied = shallowRef('')
// The client half belongs to the value it was generated with: once the field holds anything
// else (pasted, edited, cleared), it's dropped rather than handed out wrong.
let companionFor: unknown
watch(
  () => props.value,
  (v) => {
    if (companion.value !== null && v !== companionFor) companion.value = null
  },
)
async function copyCompanion() {
  if (!companion.value) return
  companionCopied.value = (await copyText(companion.value)) ? t('forms.publicKey.copied') : t('forms.publicKey.copyFailed')
}
const generateBody = computed(() => (kind.value === 'ss2022-password' ? { cipher: props.siblings.cipher } : undefined))

const str = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v))
const unset = () => (props.required ? '' : undefined)

function onText(text: string) {
  emit('update', text === '' ? unset() : text)
}

function onNumber(text: string) {
  if (text.trim() === '') emit('update', undefined)
  else if (/^-?\d+(\.\d+)?$/.test(text.trim())) emit('update', Number(text))
  // Not a number: keep the text, and let the schema check say so.
  else emit('update', text)
}

function onEnum(v: string) {
  emit('update', v === '' ? undefined : v)
}

// Lists keep the shape they came in: a single string stays a string while it has one item.
const items = computed<string[]>(() => (Array.isArray(props.value) ? props.value.map(str) : typeof props.value === 'string' ? [props.value] : []))
function writeList(next: string[]) {
  const s = shape.value
  const single = (s.kind === 'string-list' || s.kind === 'enum-list') && s.single && typeof props.value === 'string'
  if (!next.length) emit('update', undefined)
  else emit('update', single && next.length === 1 ? next[0] : next)
}
const setItem = (i: number, v: string) => writeList(items.value.map((x, j) => (j === i ? v : x)))
const removeItem = (i: number) => writeList(items.value.filter((_, j) => j !== i))
const addItem = () => writeList([...items.value, ''])
function toggleEnum(v: string, on: boolean) {
  writeList(on ? [...items.value, v] : items.value.filter((x) => x !== v))
}

// A field edited as YAML keeps the operator's text until it parses.
const yamlText = shallowRef('')
let lastParsed: string | undefined
const fingerprint = (v: unknown) => JSON.stringify(v ?? null)
watch(
  () => props.value,
  (v) => {
    if (shape.value.kind !== 'yaml' || fingerprint(v) === lastParsed) return
    lastParsed = fingerprint(v)
    yamlText.value = v === undefined ? '' : entryToYaml(v).trimEnd()
  },
  { immediate: true },
)
function onYaml(text: string) {
  yamlText.value = text
  if (text.trim() === '') {
    problems.report(null)
    lastParsed = fingerprint(undefined)
    emit('update', undefined)
    return
  }
  try {
    const value: unknown = parseEntryYaml(text)
    problems.report(null)
    lastParsed = fingerprint(value)
    emit('update', value)
  } catch (e) {
    if (e instanceof EntryYamlError) problems.report({ messageKey: e.messageKey, params: e.params })
    else problems.report({ messageKey: 'forms.problem.yamlSyntax', params: { message: e instanceof Error ? e.message : String(e) } })
  }
}

function onGenerated(out: Record<string, string>) {
  const k = kind.value
  if (!k) return
  const filled = out[FILLS[k]]
  if (filled === undefined) return
  if (shape.value.kind === 'string-list') writeList([...items.value.filter((x) => x !== ''), filled])
  else emit('update', filled)
  const half = COMPANION[k]
  companion.value = half ? (out[half] ?? null) : null
  companionFor = filled
  companionCopied.value = ''
  emit('generated', out)
}

// A client CA list takes PEM names as the certificate fields do (src/config/pem.rs:244, :361, :427 at v0.3.7).
/** The PEMs this field may name: a key field the ones with a key, the rest the ones with certificates. */
const fittingPems = computed(() => {
  const want = props.spec.key === 'key' ? 'key' : 'cert'
  return form.pems.filter((p) => pemFits(form.pemHolds.get(p), want))
})
const pemList = computed(() => (props.spec.key === 'client_ca_certs' && fittingPems.value.length ? `${id}-pems` : undefined))

const boolValue = computed(() => {
  const s = shape.value
  return typeof props.value === 'boolean' ? props.value : s.kind === 'boolean' ? (s.default ?? false) : false
})
const clearable = computed(() => shape.value.kind === 'boolean' && props.value !== undefined && !props.required && !props.locked)
const defaultText = computed(() => {
  const s = shape.value
  return 'default' in s && s.default !== undefined ? String(s.default) : ''
})
</script>

<template>
  <FieldShell
    :path="path"
    :label="label"
    :help="help"
    :problems="problems.shown()"
    @touch="problems.touch()"
    :submitted="problems.submitted.value"
    :group="shape.kind === 'string-list' || shape.kind === 'enum-list'"
    :clearable="clearable"
    @clear="emit('update', undefined)"
  >
    <template #default="{ id: controlId, describedby, invalid }">
      <!-- Text, maybe secret, maybe generated. -->
      <template v-if="shape.kind === 'string' && spec.widget === 'certificate'">
        <CertificateField :id="controlId" :value="str(value)" :describedby="describedby" :invalid="invalid" :pems="fittingPems" @update="onText" />
      </template>
      <div v-else-if="shape.kind === 'string'" class="form-row">
        <input
          :id="controlId"
          class="form-input"
          :type="masked && !revealed ? 'password' : 'text'"
          :value="str(value)"
          :list="shape.examples.length ? `${id}-examples` : undefined"
          :placeholder="defaultText || undefined"
          :readonly="locked"
          :aria-describedby="describedby"
          :aria-invalid="invalid"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          @input="onText(($event.target as HTMLInputElement).value)"
        />
        <datalist v-if="shape.examples.length" :id="`${id}-examples`">
          <option v-for="ex in shape.examples" :key="ex" :value="ex" />
        </datalist>
        <button
          v-if="masked"
          type="button"
          class="ui-btn"
          data-reveal
          :aria-pressed="revealed"
          :aria-label="t('forms.control.showLabelled', { field: label })"
          @click="revealed = !revealed"
        >
          {{ t('forms.control.show') }}
        </button>
        <GenerateButton v-if="kind" :kind="kind" :label="label" :body="generateBody" :replaces="str(value) !== ''" @generated="onGenerated" />
      </div>

      <input
        v-else-if="shape.kind === 'number'"
        :id="controlId"
        class="form-input"
        type="text"
        :inputmode="shape.range ? 'text' : shape.integer ? 'numeric' : 'decimal'"
        :value="str(value)"
        :placeholder="defaultText || undefined"
        :readonly="locked"
        :aria-describedby="describedby"
        :aria-invalid="invalid"
        @input="onNumber(($event.target as HTMLInputElement).value)"
      />

      <label v-else-if="shape.kind === 'boolean'" class="switch">
        <input
          :id="controlId"
          class="switch-input"
          type="checkbox"
          role="switch"
          :checked="boolValue"
          :disabled="locked"
          :aria-describedby="describedby"
          :aria-invalid="invalid"
          @change="emit('update', ($event.target as HTMLInputElement).checked)"
        />
        <span class="switch-track" aria-hidden="true"><span class="switch-thumb" /></span>
        <span class="switch-state">{{ boolValue ? t('forms.control.on') : t('forms.control.off') }}<template v-if="value === undefined"> · {{ t('forms.control.default') }}</template></span>
      </label>

      <select
        v-else-if="shape.kind === 'enum'"
        :id="controlId"
        class="form-input"
        :value="str(value)"
        :disabled="locked"
        :aria-describedby="describedby"
        :aria-invalid="invalid"
        @change="onEnum(($event.target as HTMLSelectElement).value)"
      >
        <option v-if="!required || value === undefined" value="">
          {{ defaultText ? t('forms.control.notSetDefault', { value: defaultText }) : t('forms.control.notSet') }}
        </option>
        <option v-for="v in shape.values" :key="v" :value="v">{{ v }}</option>
        <option v-if="typeof value === 'string' && value !== '' && !shape.values.includes(value)" :value="value">{{ value }}</option>
      </select>

      <template v-else-if="shape.kind === 'string-list'">
        <div v-for="(item, i) in items" :key="i" class="form-row" data-list-item>
          <input
            :id="i === 0 ? controlId : undefined"
            class="form-input"
            type="text"
            :value="item"
            :list="pemList"
            :aria-label="t('forms.control.item', { field: label, n: i + 1 })"
            :aria-describedby="describedby"
            :aria-invalid="invalid"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            @input="setItem(i, ($event.target as HTMLInputElement).value)"
          />
          <button type="button" class="ui-btn" :aria-label="t('forms.control.removeItem', { field: label, n: i + 1 })" @click="removeItem(i)">
            {{ t('forms.control.remove') }}
          </button>
        </div>
        <datalist v-if="pemList" :id="pemList">
          <option v-for="p in fittingPems" :key="p" :value="p" />
        </datalist>
        <div class="form-row">
          <button type="button" class="ui-btn" data-list-add @click="addItem">{{ t('forms.control.add') }}</button>
          <GenerateButton v-if="kind" :kind="kind" :label="label" @generated="onGenerated" />
        </div>
      </template>

      <div v-else-if="shape.kind === 'enum-list'" class="checks">
        <label v-for="v in shape.values" :key="v" class="check">
          <input
            type="checkbox"
            :checked="items.includes(v)"
            :aria-describedby="describedby"
            @change="toggleEnum(v, ($event.target as HTMLInputElement).checked)"
          />
          <code class="check-value">{{ v }}</code>
        </label>
      </div>

      <textarea
        v-else
        :id="controlId"
        class="form-input"
        :value="yamlText"
        rows="4"
        :aria-describedby="describedby"
        :aria-invalid="invalid"
        autocapitalize="off"
        spellcheck="false"
        @input="onYaml(($event.target as HTMLTextAreaElement).value)"
      />

      <div v-if="companion" class="companion" data-companion>
        <span class="companion-label">{{ t('forms.generate.companion') }}</span>
        <code class="companion-value">{{ companion }}</code>
        <div class="companion-actions">
          <button type="button" class="ui-btn ui-btn--small" :aria-label="t('forms.generate.copyCompanion')" @click="copyCompanion">
            {{ t('forms.publicKey.copyShort') }}
          </button>
          <span class="companion-note">{{ t('forms.generate.shownOnce') }}</span>
        </div>
        <p class="companion-status" aria-live="polite">{{ companionCopied }}</p>
      </div>
    </template>
  </FieldShell>
</template>

<style scoped>
.switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  cursor: pointer;
}

.switch-input {
  position: absolute;
  opacity: 0;
  width: 1px;
  height: 1px;
}

.switch-track {
  position: relative;
  flex: none;
  width: 2.5rem;
  height: 1.4rem;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 999px;
  transition: background 0.2s, border-color 0.2s;
}

.switch-thumb {
  position: absolute;
  top: 50%;
  left: 3px;
  width: 1rem;
  height: 1rem;
  background: var(--text-muted);
  border-radius: 50%;
  transform: translateY(-50%);
  transition: transform 0.2s, background 0.2s;
}

.switch-input:checked + .switch-track {
  background: var(--accent-glow);
  border-color: var(--border-accent);
}

.switch-input:checked + .switch-track .switch-thumb {
  background: var(--accent);
  transform: translate(1.05rem, -50%);
}

.switch-input:focus-visible + .switch-track {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.switch-input:disabled + .switch-track {
  opacity: 0.5;
}

.switch-state {
  font-size: 0.82rem;
  color: var(--text-secondary);
}

.checks {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
}

.check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  font-size: 0.78rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.check-value {
  font-family: var(--font-mono);
}

.companion {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 8px 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.companion-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.companion-note,
.companion-status {
  font-size: 0.75rem;
  color: var(--text-muted);
}

.companion-label {
  font-size: 0.75rem;
  color: var(--text-muted);
}

.companion-value {
  display: block;
  max-height: 6rem;
  overflow: auto;
  font-family: var(--font-mono);
  font-size: 0.75rem;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

@media (prefers-reduced-motion: reduce) {
  .switch-track,
  .switch-thumb {
    transition: none;
  }
}

@media (max-width: 768px), (pointer: coarse) {
  .switch,
  .check {
    min-height: 44px;
  }
}
</style>
