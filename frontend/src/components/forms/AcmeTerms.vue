<script setup lang="ts">
// An ACME source's terms of service (specs/27-protocol-forms.md, "Stage 4", Terms of service,
// and "Stage 5", Certificates). shoes compares `terms_of_service` with the directory's
// `meta.termsOfService`, as exact strings, when it orders: a mismatch, terms where the CA names
// none, or none where the CA has terms, fails issuance rather than `shoes check`
// (src/certificates/acme.rs:132-155 at v0.3.6). So this asks the hub for the directory's terms
// (`POST generate/acme-terms`), shows them as a link, and writes the URL only once the operator
// ticks "I accept these terms"; unticking takes it out. When the hub can't read the directory,
// its message shows as it came, with a field to paste the terms URL instead. Only an absolute
// https URL becomes a link or can be accepted (the hub refuses any other, this is defence in
// depth): anything else from the directory shows as plain text, and a pasted one is flagged.
//
// The save gate: terms the directory names but the entry doesn't accept, a mismatch, or a pasted
// URL not yet accepted are the form's problems, so Save refuses them. Terms that are unknown
// (the fetch failed, nothing pasted) only warn: shoes accepts the source and fails issuance.
// A source that opens with terms shows them as accepted without a fetch; the directory changing
// or "Check again" fetches.
import { computed, shallowRef, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHubEntries } from '../../composables/useHubEntries'
import { useProblems } from './context'
import FieldShell from './FieldShell.vue'

const props = defineProps<{
  /** The directory whose terms to show; empty while the operator hasn't given one. */
  directory: string
  /** The entry's `terms_of_service`. */
  value: unknown
  /** A directory change took the accepted terms out: say so, politely. */
  cleared?: boolean
}>()
const emit = defineEmits<{ update: [string | undefined] }>()
const { t } = useI18n()
const { generate } = useHubEntries()

type Phase = 'stored' | 'idle' | 'loading' | 'done' | 'error'
/** The terms the entry opened with: shown as accepted until something asks the directory. */
const stored = typeof props.value === 'string' ? props.value : ''
const phase = shallowRef<Phase>(stored ? 'stored' : 'idle')
/** The directory's terms URL; null when it names none. */
const fetched = shallowRef<string | null>(null)
const error = shallowRef('')
const pasted = shallowRef('')
let seq = 0

async function load() {
  const url = props.directory.trim()
  const mine = ++seq
  fetched.value = null
  error.value = ''
  if (!/^https?:\/\/\S+/i.test(url)) {
    phase.value = 'idle'
    return
  }
  phase.value = 'loading'
  try {
    const out = await generate('acme-terms', { directory_url: url })
    if (mine !== seq) return
    fetched.value = out.terms_of_service
    phase.value = 'done'
  } catch (e) {
    if (mine !== seq) return
    error.value = e instanceof Error && e.message ? e.message : t('forms.acme.termsFailed')
    // Terms already accepted stay so: they're the paste, ticked.
    if (!pasted.value && current.value) pasted.value = current.value
    phase.value = 'error'
  }
}
/** An absolute https URL: the only terms shown as a link or accepted. */
function isHttpsUrl(v: string): boolean {
  try {
    return new URL(v).protocol === 'https:'
  } catch {
    return false
  }
}
const storedOk = isHttpsUrl(stored)
const fetchedOk = computed(() => fetched.value !== null && isHttpsUrl(fetched.value))
const pastedTrim = computed(() => pasted.value.trim())
const pastedBad = computed(() => pastedTrim.value !== '' && !isHttpsUrl(pastedTrim.value))

const current = computed(() => (typeof props.value === 'string' ? props.value : ''))
watch(() => props.directory, load)
if (!stored) void load()
/** The URL a tick accepts: the stored one, the fetched one, or the pasted one when the fetch failed. */
const candidate = computed(() => {
  if (phase.value === 'stored') return storedOk ? stored : ''
  if (phase.value === 'done') return fetchedOk.value ? fetched.value! : ''
  if (phase.value === 'error') return pastedBad.value ? '' : pastedTrim.value
  return ''
})
const accepted = computed(() => candidate.value !== '' && current.value === candidate.value)
/** The entry accepts terms other than the directory's current ones (an older version, or another CA's). */
const stale = computed(() => current.value !== '' && phase.value === 'done' && current.value !== fetched.value)
/** Fetched and failed, nothing pasted or accepted: the source saves, and shoes can't issue. */
const unknown = computed(() => phase.value === 'error' && pastedTrim.value === '' && current.value === '')

/** What keeps Save from going ahead, as a form problem on this field. */
const blocking = computed<string | null>(() => {
  switch (phase.value) {
    case 'stored':
      return storedOk && current.value === '' ? 'termsUnaccepted' : null
    case 'done':
      if (fetched.value === null) return current.value ? 'termsNoneSet' : null
      if (!fetchedOk.value) return null
      return current.value === '' ? 'termsUnaccepted' : current.value !== fetched.value ? 'termsMismatch' : null
    case 'error':
      return pastedTrim.value !== '' && current.value !== pastedTrim.value ? 'termsPasted' : null
    default:
      return null
  }
})

function accept(on: boolean) {
  emit('update', on && candidate.value ? candidate.value : undefined)
}
function paste(v: string) {
  pasted.value = v
  // A ticked box accepted the URL as it was: a changed one needs a new tick.
  if (current.value !== '' && current.value !== v.trim()) emit('update', undefined)
}

const problems = useProblems(() => 'terms_of_service')
watchEffect(() => problems.report(blocking.value ? { messageKey: `forms.problem.cert.${blocking.value}` } : null))
</script>

<template>
  <FieldShell
    path="terms_of_service"
    :label="t('forms.field.acmeTerms')"
    :help="t('forms.help.acmeTerms')"
    :problems="problems.shown()"
    :submitted="problems.submitted.value"
    group
    @touch="problems.touch()"
  >
    <template #default="{ id, describedby }">
      <template v-if="phase === 'stored'">
        <p v-if="storedOk" class="terms-note">
          <i18n-t keypath="forms.acme.termsStored" scope="global">
            <template #link>
              <a class="terms-link touch-target" data-acme-terms-link :href="stored" target="_blank" rel="noopener noreferrer">{{ stored }}</a>
            </template>
          </i18n-t>
        </p>
        <p v-else class="terms-note" data-acme-terms-stored>{{ t('forms.acme.termsStoredText') }} <span class="terms-message">{{ stored }}</span></p>
      </template>
      <p v-else-if="phase === 'idle'" class="terms-note">{{ t('forms.acme.termsIdle') }}</p>
      <p v-else-if="phase === 'loading'" class="terms-note" role="status">{{ t('forms.acme.termsLoading') }}</p>
      <template v-else-if="phase === 'done'">
        <p v-if="fetched && fetchedOk" class="terms-note">
          <i18n-t keypath="forms.acme.termsLink" scope="global">
            <template #link>
              <a class="terms-link touch-target" data-acme-terms-link :href="fetched" target="_blank" rel="noopener noreferrer">{{ fetched }}</a>
            </template>
          </i18n-t>
        </p>
        <p v-else-if="fetched" class="terms-note terms-note--warn" data-acme-terms-unsafe>
          {{ t('forms.acme.termsUnsafe') }} <span class="terms-message">{{ fetched }}</span>
        </p>
        <p v-else class="terms-note" data-acme-terms-none>{{ t('forms.acme.termsNone') }}</p>
      </template>
      <template v-else>
        <p class="terms-error" role="alert" data-acme-terms-error>
          {{ t('forms.acme.termsError') }} <span class="terms-message">{{ error }}</span>
        </p>
        <label class="terms-sublabel" :for="`${id}-paste`">{{ t('forms.acme.termsPaste') }}</label>
        <input
          :id="`${id}-paste`"
          class="form-input"
          type="url"
          data-acme-terms-paste
          :value="pasted"
          :aria-describedby="pastedBad ? `${id}-paste-error ${describedby ?? ''}`.trim() : describedby"
          :aria-invalid="pastedBad"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          @input="paste(($event.target as HTMLInputElement).value)"
        />
        <p v-if="pastedBad" :id="`${id}-paste-error`" class="terms-error" data-acme-terms-paste-error>{{ t('forms.acme.termsPasteHttps') }}</p>
        <p v-if="unknown" class="terms-note terms-note--warn" data-acme-terms-unknown>{{ t('forms.acme.termsUnknown') }}</p>
      </template>
      <template v-if="stale">
        <p class="terms-note terms-note--warn" data-acme-terms-stale>{{ t(fetched ? 'forms.acme.termsStale' : 'forms.acme.termsStaleNone', { url: current }) }}</p>
        <div v-if="!fetched" class="form-row">
          <button type="button" class="ui-btn" data-acme-terms-remove @click="emit('update', undefined)">{{ t('forms.acme.termsRemove') }}</button>
        </div>
      </template>
      <label v-if="candidate" class="terms-accept">
        <input type="checkbox" class="terms-check" data-acme-accept :checked="accepted" :aria-describedby="describedby" @change="accept(($event.target as HTMLInputElement).checked)" />
        <span>{{ t('forms.acme.termsAccept') }}</span>
      </label>
      <div v-if="phase === 'stored' || phase === 'error' || phase === 'done'" class="form-row">
        <button type="button" class="ui-btn" data-acme-terms-retry @click="load">{{ t('forms.acme.termsRetry') }}</button>
      </div>
      <p class="terms-note terms-live" role="status" data-acme-terms-cleared>{{ cleared ? t('forms.acme.termsCleared') : '' }}</p>
    </template>
  </FieldShell>
</template>

<style scoped>
.terms-note {
  margin: 0;
  font-size: 0.82rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.terms-note--warn {
  color: var(--text-primary);
  border-left: 3px solid var(--warning);
  padding-left: 8px;
}

.terms-live:empty {
  /* Always there, so screen readers hear the note when it comes; no gap while it's empty. */
  margin-top: -8px;
}

.terms-link {
  color: var(--accent);
  font-family: var(--font-mono);
}

.terms-error {
  margin: 0;
  font-size: 0.82rem;
  color: var(--danger);
  overflow-wrap: anywhere;
}

.terms-message {
  font-family: var(--font-mono);
}

.terms-sublabel {
  font-size: 0.78rem;
  color: var(--text-secondary);
}

.terms-accept {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
  font-size: 0.86rem;
  cursor: pointer;
}

.terms-check {
  accent-color: var(--accent);
}

@media (max-width: 768px), (pointer: coarse) {
  .terms-accept {
    min-height: 44px;
  }
}
</style>
