<script setup lang="ts">
// A `certificate_source` entry's form (specs/27-protocol-forms.md, "Stage 4", Certificates):
// Files (two paths) or ACME. Facts from shoes v0.3.6, under src/certificates/:
// - the type picks the keys (`SourceConfig`, mod.rs:32-37, `deny_unknown_fields`), so a switch
//   takes the other type's keys out and holds them in memory, as a group type switch does;
// - ACME's directory is Let's Encrypt, its staging (a new source's), or Other (acme.rs:30-55); contacts are
//   `mailto:` URLs (mod.rs:462-468), so the form takes emails and writes the URL;
// - HTTP-01 listens on addresses with nonzero ports, prefilled 0.0.0.0:80 (mod.rs:469-475);
// - `terms_of_service` must equal the directory's when shoes orders (acme.rs:135-152): AcmeTerms
//   fetches it and writes it only once accepted, and a new directory drops the accepted one
//   and says so (`termsCleared`, until terms are accepted again);
// - `state_dir` holds the account and certificate, and `shoes check` refuses a source whose
//   directory or domains differ from its state.json (acme.rs:466-468). A new source's follows its
//   name (`<data dir>/acme/<name>`); an existing one's is swapped for a new directory, one no
//   other source has, while the domains or the directory differ from what it opened with, and
//   comes back when they're restored. A directory the operator typed stays theirs.
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj, siblingsOf, withKey, type Obj } from '../../forms/field-shape'
import { freeName } from '../../forms/presets'
import { ACME_CHALLENGE_FIELDS, ACME_CHALLENGE_TYPES, ACME_DEFAULT_DIRECTORY, ACME_DIRECTORIES, CERT_SOURCE_FIELDS, CERT_SOURCE_TYPES, type CertSourceType } from '../../forms/registry'
import { expand, propertiesOf, type Schema } from '../../lib/schema-walk'
import AcmeTerms from './AcmeTerms.vue'
import { useForm, useProblems } from './context'
import FieldGroup from './FieldGroup.vue'
import FieldShell from './FieldShell.vue'
import SchemaField from './SchemaField.vue'

const props = defineProps<{ value: Obj; parts: Schema[]; fresh: boolean }>()
const emit = defineEmits<{ update: [Obj] }>()
const { t } = useI18n()
const form = useForm()

const FILES_KEYS = ['cert', 'key']
const ACME_KEYS = ['domains', 'directory_url', 'contacts', 'challenge', 'terms_of_service', 'state_dir', 'ca_cert']
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])
const str = (v: unknown) => (typeof v === 'string' ? v : '')

const type = computed<CertSourceType>(() => (props.value.type === 'acme' ? 'acme' : 'files'))
const fields = computed(() => CERT_SOURCE_FIELDS[type.value])
const custom = computed(() => (type.value === 'acme' ? ['type', 'directory_url', 'contacts', 'challenge', 'terms_of_service', 'state_dir'] : ['type']))
const schemasOf = (key: string) => propertiesOf(props.parts).get(key) ?? []

/** The panel's state directory for a source named `name`, when the hub's data dir is known. */
const autoDir = (name: unknown) => (form.dirs && typeof name === 'string' && name ? `${form.dirs.data}/acme/${name}` : '')

// ── State directory ──
const opened = props.value
const openedAcme =
  !props.fresh && opened.type === 'acme' && str(opened.state_dir)
    ? { dir: str(opened.state_dir), domains: JSON.stringify(asList(opened.domains)), url: opened.directory_url }
    : null
const stateTyped = shallowRef(false)
const otherDirs = computed(() =>
  [...(form.certificateSources ?? new Map<string, Obj>()).values()].flatMap((s) => (s.type === 'acme' && typeof s.state_dir === 'string' ? [s.state_dir] : [])),
)
const proposal = computed(() => (openedAcme ? freeName(openedAcme.dir, [openedAcme.dir, ...otherDirs.value]) : ''))
const sameIdentity = (e: Obj) => !openedAcme || (JSON.stringify(asList(e.domains)) === openedAcme.domains && e.directory_url === openedAcme.url)

function withState(next: Obj): Obj {
  if (next.type !== 'acme' || stateTyped.value) return next
  if (openedAcme) {
    const dir = sameIdentity(next) ? openedAcme.dir : proposal.value
    return next.state_dir === dir ? next : withKey(next, 'state_dir', dir)
  }
  // A new source: the directory follows the name while it's the panel's.
  const before = props.value
  if (next.certificate_source !== before.certificate_source && before.state_dir === autoDir(before.certificate_source) && autoDir(next.certificate_source)) {
    return withKey(next, 'state_dir', autoDir(next.certificate_source))
  }
  return next
}
/** Shown while the domains or the directory differ from what the source opened with. */
const stateNote = computed(() => {
  if (!openedAcme || type.value !== 'acme' || sameIdentity(props.value)) return null
  return str(props.value.state_dir) === openedAcme.dir ? t('forms.acme.stateKeep', { dir: openedAcme.dir }) : t('forms.acme.stateNew', { dir: str(props.value.state_dir), old: openedAcme.dir })
})

/** A directory change took accepted terms out: AcmeTerms says so until terms are accepted again. */
const termsCleared = shallowRef(false)
/** Every write goes through here: the terms belong to one directory, the state to its identity. */
function update(next: Obj) {
  let out = next
  if (out.directory_url !== props.value.directory_url && Object.hasOwn(out, 'terms_of_service')) {
    if (typeof out.terms_of_service === 'string' && out.terms_of_service !== '') termsCleared.value = true
    out = withKey(out, 'terms_of_service', undefined)
  } else if (typeof out.terms_of_service === 'string' && out.terms_of_service !== '' && out.terms_of_service !== props.value.terms_of_service) {
    termsCleared.value = false
  }
  emit('update', withState(out))
}

// ── Type ──
const typeMemory = new Map<string, unknown>()
function pickType(next: CertSourceType) {
  if (next === type.value) return
  let out = withKey(props.value, 'type', next)
  const leaving = next === 'acme' ? FILES_KEYS : ACME_KEYS
  for (const k of leaving) {
    if (Object.hasOwn(out, k)) typeMemory.set(k, out[k])
    out = withKey(out, k, undefined)
  }
  const prefill: Obj =
    next === 'acme'
      ? { domains: [''], directory_url: ACME_DEFAULT_DIRECTORY, challenge: { type: 'http01', ...ACME_CHALLENGE_TYPES[0].prefill }, state_dir: autoDir(props.value.certificate_source) }
      : { cert: '', key: '' }
  for (const k of next === 'acme' ? ACME_KEYS : FILES_KEYS) {
    if (typeMemory.has(k)) out = withKey(out, k, typeMemory.get(k))
    else if (Object.hasOwn(prefill, k)) out = withKey(out, k, prefill[k])
  }
  update(out)
}
const typeProblems = useProblems(() => 'type')

// ── Directory ──
type DirectoryId = 'letsencrypt' | 'staging' | 'other'
const directoryUrl = computed(() => str(props.value.directory_url))
const pickedOther = shallowRef(false)
const directoryId = computed<DirectoryId>(() => (pickedOther.value ? 'other' : (ACME_DIRECTORIES.find((d) => d.url === directoryUrl.value)?.id ?? 'other')))
let otherUrl = directoryId.value === 'other' ? directoryUrl.value : ''
/** The URL whose terms are shown: the select's, or the Other URL once it's left (not on every keystroke). */
const termsUrl = shallowRef(directoryUrl.value)
function pickDirectory(id: DirectoryId) {
  if (id === 'other') {
    pickedOther.value = true
    update(withKey(props.value, 'directory_url', otherUrl))
    termsUrl.value = otherUrl
    return
  }
  if (directoryId.value === 'other') otherUrl = directoryUrl.value
  pickedOther.value = false
  const url = ACME_DIRECTORIES.find((d) => d.id === id)!.url
  update(withKey(props.value, 'directory_url', url))
  termsUrl.value = url
}
function typeUrl(v: string) {
  otherUrl = v
  update(withKey(props.value, 'directory_url', v))
}
const directoryProblems = useProblems(() => 'directory_url')

// ── Contacts: emails, written as mailto: URLs ──
const MAILTO = 'mailto:'
const contactRows = shallowRef<string[]>(asList(props.value.contacts).map((c) => (typeof c === 'string' && c.startsWith(MAILTO) ? c.slice(MAILTO.length) : String(c))))
const shownContacts = computed(() => (contactRows.value.length ? contactRows.value : ['']))
function writeContacts(rows: string[]) {
  contactRows.value = rows
  const list = rows.map((r) => r.trim()).filter((r) => r !== '').map((r) => (r.startsWith(MAILTO) ? r : `${MAILTO}${r}`))
  update(withKey(props.value, 'contacts', list.length ? list : undefined))
}
const setContact = (i: number, v: string) => writeContacts(shownContacts.value.map((x, j) => (j === i ? v : x)))
const removeContact = (i: number) => writeContacts(shownContacts.value.filter((_, j) => j !== i))
const addContact = () => (contactRows.value = [...shownContacts.value, ''])
const contactProblems = useProblems(() => 'contacts', true)

// ── Challenge ──
type ChallengeType = 'http01' | 'tls_alpn01'
const challenge = computed<Obj>(() => (isObj(props.value.challenge) ? props.value.challenge : {}))
const challengeType = computed(() => (challenge.value.type === 'tls_alpn01' ? 'tls_alpn01' : challenge.value.type === 'http01' ? 'http01' : ''))
const challengeMemory = new Map<string, Obj>()
function pickChallenge(next: ChallengeType) {
  if (next === challengeType.value) return
  if (challengeType.value) challengeMemory.set(challengeType.value, challenge.value)
  const prefill = ACME_CHALLENGE_TYPES.find((c) => c.type === next)!.prefill
  update(withKey(props.value, 'challenge', challengeMemory.get(next) ?? { type: next, ...prefill }))
}
const challengeParts = computed(() => schemasOf('challenge').flatMap((s) => expand(s, siblingsOf(challenge.value), form.root)))
const listenSpec = ACME_CHALLENGE_FIELDS.find((f) => f.key === 'listen')!
const challengeProblems = useProblems(() => 'challenge')

// ── State directory field ──
function typeState(v: string) {
  stateTyped.value = true
  update(withKey(props.value, 'state_dir', v))
}
const stateProblems = useProblems(() => 'state_dir')
</script>

<template>
  <FieldGroup :value="value" :fields="fields" :parts="parts" :segments="[]" name="root" :custom="custom" @update="update">
    <template #field-type>
      <FieldShell
        path="type"
        :label="t('forms.field.certSourceType')"
        :help="t(type === 'acme' ? 'forms.help.certSourceType' : 'forms.acme.filesHelp')"
        :problems="typeProblems.shown()"
        :submitted="typeProblems.submitted.value"
        @touch="typeProblems.touch()"
      >
        <template #default="{ id, describedby, invalid }">
          <select
            :id="id"
            class="form-input"
            data-cert-type
            :value="type"
            :aria-describedby="describedby"
            :aria-invalid="invalid"
            @change="pickType(($event.target as HTMLSelectElement).value as CertSourceType)"
          >
            <option v-for="c in CERT_SOURCE_TYPES" :key="c.type" :value="c.type">{{ t(c.titleKey) }}</option>
          </select>
        </template>
      </FieldShell>
    </template>

    <template #field-directory_url>
      <FieldShell
        path="directory_url"
        :label="t('forms.field.acmeDirectory')"
        :help="t('forms.help.acmeDirectory')"
        :problems="directoryProblems.shown()"
        :submitted="directoryProblems.submitted.value"
        @touch="directoryProblems.touch()"
      >
        <template #default="{ id, describedby, invalid }">
          <select
            :id="id"
            class="form-input"
            data-acme-directory
            :value="directoryId"
            :aria-describedby="describedby"
            :aria-invalid="invalid"
            @change="pickDirectory(($event.target as HTMLSelectElement).value as DirectoryId)"
          >
            <option v-for="d in ACME_DIRECTORIES" :key="d.id" :value="d.id">{{ t(d.titleKey) }}</option>
            <option value="other">{{ t('forms.acmeDirectoryName.other') }}</option>
          </select>
          <template v-if="directoryId === 'other'">
            <label class="acme-sublabel" :for="`${id}-url`">{{ t('forms.acme.directoryUrl') }}</label>
            <input
              :id="`${id}-url`"
              class="form-input"
              type="url"
              data-acme-directory-url
              :value="directoryUrl"
              :aria-describedby="describedby"
              :aria-invalid="invalid"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              @input="typeUrl(($event.target as HTMLInputElement).value)"
              @change="termsUrl = ($event.target as HTMLInputElement).value"
            />
          </template>
        </template>
      </FieldShell>
    </template>

    <template #field-contacts>
      <FieldShell
        path="contacts"
        :label="t('forms.field.acmeContacts')"
        :help="t('forms.help.acmeContacts')"
        :problems="contactProblems.shown()"
        :submitted="contactProblems.submitted.value"
        group
        @touch="contactProblems.touch()"
      >
        <template #default="{ describedby, invalid }">
          <div v-for="(c, i) in shownContacts" :key="i" class="form-row">
            <input
              class="form-input"
              type="email"
              :data-acme-contact="i"
              :value="c"
              :aria-label="t('forms.control.item', { field: t('forms.field.acmeContacts'), n: i + 1 })"
              :aria-describedby="describedby"
              :aria-invalid="invalid"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              @input="setContact(i, ($event.target as HTMLInputElement).value)"
            />
            <button
              v-if="shownContacts.length > 1 || c !== ''"
              type="button"
              class="ui-btn"
              :aria-label="t('forms.control.removeItem', { field: t('forms.field.acmeContacts'), n: i + 1 })"
              @click="removeContact(i)"
            >
              {{ t('forms.control.remove') }}
            </button>
          </div>
          <div class="form-row">
            <button type="button" class="ui-btn" data-acme-contact-add @click="addContact">{{ t('forms.control.add') }}</button>
          </div>
        </template>
      </FieldShell>
    </template>

    <template #field-challenge>
      <fieldset class="acme-section" data-section="challenge">
        <legend class="acme-section-title">{{ t('forms.field.acmeChallenge') }}</legend>
        <FieldShell
          path="challenge"
          :label="t('forms.field.acmeChallengeType')"
          :help="t(challengeType === 'tls_alpn01' ? 'forms.acme.tlsAlpnHelp' : 'forms.help.acmeChallengeType')"
          :problems="challengeProblems.shown()"
          :submitted="challengeProblems.submitted.value"
          @touch="challengeProblems.touch()"
        >
          <template #default="{ id, describedby, invalid }">
            <select
              :id="id"
              class="form-input"
              data-acme-challenge
              :value="challengeType"
              :aria-describedby="describedby"
              :aria-invalid="invalid"
              @change="pickChallenge(($event.target as HTMLSelectElement).value as ChallengeType)"
            >
              <option v-if="!challengeType" value="" disabled>{{ t('forms.acme.challengePick') }}</option>
              <option v-for="c in ACME_CHALLENGE_TYPES" :key="c.type" :value="c.type">{{ t(c.titleKey) }}</option>
            </select>
          </template>
        </FieldShell>
        <SchemaField
          v-if="challengeType === 'http01'"
          :spec="listenSpec"
          :schemas="propertiesOf(challengeParts).get('listen') ?? []"
          :value="challenge.listen"
          :required="true"
          :segments="['challenge', 'listen']"
          :siblings="challenge"
          @update="update(withKey(value, 'challenge', withKey(challenge, 'listen', $event)))"
        />
      </fieldset>
    </template>

    <template #field-terms_of_service>
      <AcmeTerms :directory="termsUrl" :value="value.terms_of_service" :cleared="termsCleared" @update="update(withKey(value, 'terms_of_service', $event))" />
    </template>

    <template #field-state_dir>
      <FieldShell
        path="state_dir"
        :label="t('forms.field.acmeStateDir')"
        :help="t('forms.help.acmeStateDir')"
        :problems="stateProblems.shown()"
        :submitted="stateProblems.submitted.value"
        @touch="stateProblems.touch()"
      >
        <template #default="{ id, describedby, invalid }">
          <input
            :id="id"
            class="form-input"
            type="text"
            :value="str(value.state_dir)"
            :aria-describedby="describedby"
            :aria-invalid="invalid"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            @input="typeState(($event.target as HTMLInputElement).value)"
          />
        </template>
      </FieldShell>
      <p v-if="stateNote" class="acme-note" role="status" data-acme-state-note>{{ stateNote }}</p>
    </template>
  </FieldGroup>
</template>

<style scoped>
.acme-sublabel {
  margin-top: 6px;
  font-size: 0.78rem;
  color: var(--text-secondary);
}

.acme-section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
  margin: 0;
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.acme-section-title {
  padding: 0 6px;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.acme-note {
  margin: -8px 0 0;
  padding: 8px 10px;
  border: 1px solid var(--warning);
  border-radius: var(--radius-sm);
  font-size: 0.8rem;
  line-height: 1.5;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

@media (max-width: 480px) {
  .acme-section {
    padding: 12px;
  }
}
</style>
