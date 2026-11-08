<script setup lang="ts">
// Adding a certificate entry (specs/27-protocol-forms.md, "Stage 4", Certificates): a Files
// source (a certificate and key on disk), an ACME source, or a PEM. It builds the entry and hands
// it to the page, whose form does the rest. The name follows the choice until the operator types
// one; it's free among the entries of its kind, the only names shoes compares it with ("invalid
// or duplicate certificate_source name", "named pem already exists",
// src/certificates/mod.rs:641-657 at v0.3.7). A new ACME source starts on Let's Encrypt with
// HTTP-01 on 0.0.0.0:80 and the state directory `<data dir>/acme/<name>` (acme.rs:412-435).
import { computed, nextTick, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { freeName } from '../../forms/presets'
import { ACME_CHALLENGE_TYPES, ACME_DEFAULT_DIRECTORY } from '../../forms/registry'
import type { HubDirs } from '../../types/hub'

type Obj = Record<string, unknown>
type Start = 'files' | 'acme' | 'pem'

const props = defineProps<{
  open: boolean
  /** Every certificate source name, from every source. */
  sources: string[]
  /** Every PEM name, from every source. */
  pems: string[]
  /** The hub's dirs, for the ACME state directory. */
  dirs: HubDirs | null
}>()
const emit = defineEmits<{ create: [entry: Obj, kind: 'certificate_source' | 'pem']; close: [] }>()
const { t } = useI18n()

const STARTS: readonly Start[] = ['files', 'acme', 'pem']
const BASE_NAMES: Record<Start, string> = { files: 'certs', acme: 'acme', pem: 'pem' }

const name = shallowRef('')
const typed = shallowRef(false)
const start = shallowRef<Start>('files')
const dialog = shallowRef<HTMLDialogElement | null>(null)
const heading = shallowRef<HTMLElement | null>(null)

const suggested = computed(() => freeName(BASE_NAMES[start.value], start.value === 'pem' ? props.pems : props.sources))
watch(suggested, (s) => {
  if (!typed.value) name.value = s
})

watch(
  () => props.open,
  async (open) => {
    const el = dialog.value
    if (!el) return
    if (open) {
      start.value = 'files'
      typed.value = false
      name.value = suggested.value
      if (!el.open) {
        if (typeof el.showModal === 'function') el.showModal()
        else el.setAttribute('open', '')
      }
      await nextTick()
      heading.value?.focus()
    } else if (el.open) {
      if (typeof el.close === 'function') el.close()
      else el.removeAttribute('open')
    }
  },
  { flush: 'post' },
)

function onName(e: Event) {
  name.value = (e.target as HTMLInputElement).value
  typed.value = true
}

function next() {
  const n = name.value.trim()
  if (!n) return
  if (start.value === 'pem') {
    emit('create', { pem: n, path: '' }, 'pem')
    return
  }
  if (start.value === 'files') {
    emit('create', { certificate_source: n, type: 'files', cert: '', key: '' }, 'certificate_source')
    return
  }
  const http01 = ACME_CHALLENGE_TYPES[0]
  emit(
    'create',
    {
      certificate_source: n,
      type: 'acme',
      domains: [''],
      directory_url: ACME_DEFAULT_DIRECTORY,
      challenge: { type: http01.type, ...http01.prefill },
      state_dir: props.dirs ? `${props.dirs.data}/acme/${n}` : '',
    },
    'certificate_source',
  )
}

function onCancel(e: Event) {
  e.preventDefault()
  emit('close')
}
</script>

<template>
  <dialog ref="dialog" class="add-dialog" aria-labelledby="add-certificate-title" @cancel="onCancel" @close="open && emit('close')">
    <form v-if="open" class="add-certificate" @submit.prevent="next">
      <h2 id="add-certificate-title" ref="heading" class="add-title" tabindex="-1">{{ t('certificates.addDialog.title') }}</h2>

      <fieldset class="add-group">
        <legend class="add-legend">{{ t('certificates.addDialog.start') }}</legend>
        <template v-for="s in STARTS" :key="s">
          <label class="add-option">
            <input v-model="start" class="add-radio" type="radio" name="add-certificate-start" :value="s" :data-test="`start-${s}`" />
            <span>{{ t(`certificates.addDialog.${s}`) }}</span>
          </label>
          <p class="add-hint">{{ t(`certificates.addDialog.${s}Hint`) }}</p>
        </template>
      </fieldset>

      <div class="add-field">
        <label class="add-label" for="add-certificate-name">{{ t('certificates.addDialog.name') }}</label>
        <input id="add-certificate-name" :value="name" class="add-input" type="text" autocomplete="off" spellcheck="false" data-test="add-name" @input="onName" />
      </div>

      <div class="add-actions">
        <button type="button" class="ui-btn" data-test="add-cancel" @click="emit('close')">{{ t('certificates.addDialog.cancel') }}</button>
        <button type="submit" class="ui-btn ui-btn--tinted" :disabled="!name.trim()" data-test="add-next">{{ t('certificates.addDialog.next') }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.add-dialog {
  --btn-bg: var(--bg-elevated);
  margin: auto;
  width: min(92vw, 32rem);
  max-height: 90vh;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-card);
}

.add-dialog::backdrop {
  background: var(--scrim);
  backdrop-filter: blur(2px);
}

.add-certificate {
  display: flex;
  flex-direction: column;
  gap: 16px;
  --add-pad: 24px;
  padding: var(--add-pad);
}

.add-title {
  font-size: 1.05rem;
  font-weight: 600;
}

.add-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.add-label {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.add-input {
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.86rem;
}

.add-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.add-legend {
  padding: 0 6px;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.add-hint {
  margin: 0 0 4px 26px;
  font-size: 0.76rem;
  color: var(--text-muted);
}

.add-option {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
  font-size: 0.86rem;
  cursor: pointer;
}

.add-radio {
  accent-color: var(--accent);
}

/* Pinned to the dialog's bottom edge while the choices above scroll, as the review dialog's is. */
.add-actions {
  position: sticky;
  bottom: 0;
  z-index: 1;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  /* Bleeds to the dialog's edges by its padding, which narrows on phones. */
  margin: 0 calc(-1 * var(--add-pad)) calc(-1 * var(--add-pad));
  padding: 14px var(--add-pad) max(var(--add-pad), env(safe-area-inset-bottom, 0px));
  border-top: 1px solid var(--border);
  background: var(--bg-surface);
}

@media (max-width: 768px), (pointer: coarse) {
  .add-option,
  .add-input {
    min-height: 44px;
  }
}

@media (max-width: 480px) {
  .add-certificate {
    --add-pad: 16px;
  }
}
</style>
