<script setup lang="ts">
// A listener's share links (specs/29-share-links.md): the hub builds them, one per credential,
// and this dialog shows each as a QR code and a copyable link. The hub doesn't know the name
// clients reach it by, so the dialog asks: the address starts as the host the panel was opened
// on and the last one used is remembered in this browser (it's no secret). A link is a
// credential: it lives only in this dialog's state and is dropped when the dialog closes, and
// its text stays masked until Show. The QR code shows at once, since showing it is the point.
// A WireGuard client (spec 32) has a config file instead of a link: the same, with Download.
import { computed, nextTick, onScopeDispose, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHubEntries } from '../../composables/useHubEntries'
import { copyText } from '../../lib/clipboard'
import { downloadText } from '../../lib/download'
import type { ShareResult } from '../../types/hub'
import ShareQr from './ShareQr.vue'

const props = defineProps<{
  open: boolean
  /** The listener: a panel row by its id, or a YAML editor entry by its item index. */
  target: { id: number } | { index: number } | null
  /** The listener's label, for the title and the QR code's accessible name. */
  name: string
  /** The listener serves a certificate that may be self-signed: offer the switch. */
  selfSigned: boolean
  /** One WireGuard client of the listener: only its config. */
  client?: { key: string; name: string } | null
  /** One user of the shared listener (spec 31): only their config, or their link. */
  user?: { id: string; name: string; link?: boolean } | null
  /** The user's other listeners (spec 35): with several, the dialog switches between them and the page changes `target`. */
  choices?: Array<{ id: number; label: string; /** It isn't running: nothing to show. */ off?: boolean }>
  /** Say that this is the listener's own credential, and that users are the way to give access (spec 35). */
  ownNote?: boolean
}>()
const emit = defineEmits<{ close: []; choose: [id: number] }>()
const { t } = useI18n()
const entries = useHubEntries()

const HOST_KEY = 'shoes-panel:share-host'
const LOOPBACK = /^(localhost|127(\.\d+){3}|\[?::1\]?)$/i

function startHost(): string {
  try {
    const saved = localStorage.getItem(HOST_KEY)
    if (saved) return saved
  } catch {
    // Storage is off: start from the address bar.
  }
  const here = typeof location === 'undefined' ? '' : location.hostname
  return LOOPBACK.test(here) ? '' : here.replace(/^\[(.*)\]$/, '$1')
}

const host = shallowRef('')
const port = shallowRef('')
const insecure = shallowRef(false)
const result = shallowRef<ShareResult | null>(null)
const error = shallowRef<string | null>(null)
const loading = shallowRef(false)
const shown = shallowRef<ReadonlySet<number>>(new Set())
const copied = shallowRef<number | null>(null)
const copyFailed = shallowRef<number | null>(null)

const dialog = shallowRef<HTMLDialogElement | null>(null)
const heading = shallowRef<HTMLElement | null>(null)

const portNumber = computed(() => {
  const p = port.value.trim()
  if (p === '') return undefined
  const n = Number(p)
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null
})

let seq = 0
let timer: ReturnType<typeof setTimeout> | undefined

async function load() {
  const target = props.target
  const address = host.value.trim()
  const mine = ++seq
  if (target === null || address === '' || portNumber.value === null) {
    result.value = null
    error.value = null
    loading.value = false
    return
  }
  loading.value = true
  try {
    const body = { host: address, ...(portNumber.value ? { port: portNumber.value } : {}), ...(insecure.value ? { insecure: true } : {}), ...(props.client ? { client: props.client.key } : {}), ...(props.user ? { user: props.user.id } : {}) }
    // A YAML editor entry is read against the live revision, which this instance must know first.
    if ('index' in target && entries.view.value === null) await entries.load()
    const out = 'id' in target ? await entries.share(target.id, body) : await entries.shareCustom(target.index, body)
    if (mine !== seq) return
    result.value = out
    error.value = null
    shown.value = new Set()
    try {
      localStorage.setItem(HOST_KEY, address)
    } catch {
      // Not remembered, then.
    }
  } catch (e) {
    if (mine !== seq) return
    result.value = null
    error.value = (e as Error).message
  } finally {
    if (mine === seq) loading.value = false
  }
}

function forget() {
  seq++
  clearTimeout(timer)
  result.value = null
  error.value = null
  loading.value = false
  shown.value = new Set()
  copied.value = null
  copyFailed.value = null
}

/** A typed change waits a moment, so each keystroke isn't a request. */
function later() {
  clearTimeout(timer)
  timer = setTimeout(load, 300)
}

watch(
  () => props.open,
  async (open) => {
    await nextTick()
    const el = dialog.value
    if (!el) return
    if (open) {
      host.value = startHost()
      port.value = ''
      insecure.value = false
      forget()
      if (!el.open) {
        if (typeof el.showModal === 'function') el.showModal()
        else el.setAttribute('open', '')
      }
      await nextTick()
      heading.value?.focus()
      void load()
    } else {
      forget()
      if (el.open) {
        if (typeof el.close === 'function') el.close()
        else el.removeAttribute('open')
      }
    }
  },
  { immediate: true },
)
onScopeDispose(forget)

/** The listener shown, of a user's several. */
const current = computed(() => (props.target && 'id' in props.target ? props.target.id : null))
// Another of them: the same address, that listener's link or config.
watch(current, (now, was) => {
  if (!props.open || now === null || was === null) return
  insecure.value = false
  forget()
  void load()
})

function toggle(i: number) {
  const next = new Set(shown.value)
  if (next.has(i)) next.delete(i)
  else next.add(i)
  shown.value = next
}

async function copy(i: number, uri: string) {
  const ok = await copyText(uri)
  copied.value = ok ? i : null
  copyFailed.value = ok ? null : i
}

/** The dialog's wording: about links, or about one client's config. */
const one = computed(() => props.client ?? (props.user?.link ? null : props.user) ?? null)
const say = (key: 'secret' | 'needHost' | 'loading') => {
  if (key === 'secret' && props.user) return t(one.value ? 'listeners.share.config.secretUser' : 'listeners.share.secretUser')
  return t(one.value ? `listeners.share.config.${key}` : `listeners.share.${key}`)
}
const titleText = computed(() => {
  if (one.value) return t('listeners.share.config.title', { name: one.value.name })
  return props.user ? t('listeners.share.titleUser', { name: props.user.name }) : t('listeners.share.title', { name: props.name })
})
const failedText = (message: string) => t(one.value ? 'listeners.share.config.failed' : 'listeners.share.failed', { message })
/** Configs follow the links in `shown` and `copied`. */
const configAt = (i: number) => (result.value?.links.length ?? 0) + i

/** The hub's reason codes (`share.rs`) and their message keys; an unknown one reads as no link format. */
const REASONS: Record<string, string> = {
  no_link_format: 'noLinkFormat',
  needs_tls: 'needsTls',
  vless_encryption: 'vlessEncryption',
  reality_mldsa65: 'realityMldsa65',
  trojan_shadowsocks: 'trojanShadowsocks',
  bad_key: 'badKey',
  no_credential: 'noCredential',
  client_key_unknown: 'clientKeyUnknown',
}
const reasonText = (reason: string) => t(`listeners.share.reason.${REASONS[reason] ?? 'noLinkFormat'}`)
const ASSUMED = ['fp', 'sni']
const assumedText = (keys: string[]) => keys.filter((k) => ASSUMED.includes(k)).map((k) => t(`listeners.share.assumed.${k}`))
const qrLabel = (label: string) => (label ? t('listeners.share.qrLabelled', { name: props.name, label }) : t('listeners.share.qr', { name: props.name }))
</script>

<template>
  <dialog ref="dialog" class="share-dialog" aria-labelledby="share-title" @cancel.prevent="emit('close')" @close="open && emit('close')">
    <div v-if="open" class="share">
      <h2 id="share-title" ref="heading" class="share-title" tabindex="-1">{{ titleText }}</h2>
      <p class="share-note">{{ say('secret') }}</p>
      <p v-if="ownNote" class="share-note" data-test="share-own">{{ t('listeners.share.own') }}</p>
      <div v-if="choices && choices.length > 1" class="share-choices" role="group" aria-labelledby="share-choices-label" data-test="share-choices">
        <span id="share-choices-label" class="share-label share-choices-label">{{ t('listeners.share.choices') }}</span>
        <button
          v-for="c in choices"
          :key="c.id"
          type="button"
          class="ui-btn ui-btn--small share-choice"
          :class="{ 'ui-btn--tinted': c.id === current }"
          :aria-pressed="c.id === current"
          :disabled="c.off"
          data-test="share-choice"
          @click="c.id !== current && emit('choose', c.id)"
        >
          {{ c.off ? t('listeners.share.choiceOff', { name: c.label }) : c.label }}
        </button>
      </div>

      <div class="share-fields">
        <label class="share-field">
          <span class="share-label">{{ t('listeners.share.host') }}</span>
          <input
            v-model="host"
            class="share-input"
            type="text"
            autocapitalize="off"
            autocomplete="off"
            spellcheck="false"
            aria-describedby="share-host-help"
            data-test="share-host"
            @input="later"
          />
          <small id="share-host-help" class="share-help">{{ t('listeners.share.hostHelp') }}</small>
        </label>
        <label class="share-field share-field--port">
          <span class="share-label">{{ t('listeners.share.port') }}</span>
          <input
            v-model="port"
            class="share-input"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            :placeholder="t('listeners.share.portPlaceholder')"
            :aria-invalid="portNumber === null"
            aria-describedby="share-port-help"
            data-test="share-port"
            @input="later"
          />
          <small id="share-port-help" class="share-help" :class="{ 'share-help--bad': portNumber === null }">
            {{ portNumber === null ? t('listeners.share.portBad') : t('listeners.share.portHelp') }}
          </small>
        </label>
      </div>
      <label v-if="selfSigned" class="share-check">
        <input v-model="insecure" type="checkbox" data-test="share-insecure" @change="load" />
        <span>
          {{ t('listeners.share.insecure') }}
          <small class="share-help">{{ t('listeners.share.insecureHelp') }}</small>
        </span>
      </label>

      <p class="share-status" role="status" aria-live="polite">{{ loading ? say('loading') : '' }}</p>
      <p v-if="!host.trim()" class="share-empty" data-test="share-need-host">{{ say('needHost') }}</p>
      <p v-if="error" class="share-error" role="alert" data-test="share-error">{{ failedText(error) }}</p>

      <template v-if="result">
        <section v-for="(link, i) in result.links" :key="i" class="share-link" data-test="share-link">
          <h3 v-if="link.label" class="share-link-title">{{ link.label }}</h3>
          <ShareQr :text="link.uri" :label="qrLabel(link.label)" />
          <div class="share-uri">
            <label class="share-label" :for="`share-uri-${i}`">{{ t('listeners.share.link') }}</label>
            <input
              :id="`share-uri-${i}`"
              class="share-input share-uri-input"
              :type="shown.has(i) ? 'text' : 'password'"
              readonly
              autocomplete="off"
              spellcheck="false"
              :value="link.uri"
              data-test="share-uri"
            />
            <div class="share-uri-actions">
              <button type="button" class="ui-btn ui-btn--small" :aria-pressed="shown.has(i)" data-test="share-show" @click="toggle(i)">
                {{ shown.has(i) ? t('listeners.share.hide') : t('listeners.share.show') }}
              </button>
              <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" data-test="share-copy" @click="copy(i, link.uri)">{{ t('listeners.share.copy') }}</button>
              <span class="share-copied" role="status" aria-live="polite">
                {{ copied === i ? t('listeners.share.copied') : copyFailed === i ? t('listeners.share.copyFailed') : '' }}
              </span>
            </div>
          </div>
          <p v-for="(line, k) in assumedText(link.assumed)" :key="k" class="share-help" data-test="share-assumed">{{ line }}</p>
        </section>

        <section v-for="(c, i) in result.configs" :key="`config-${i}`" class="share-link" data-test="share-config">
          <h3 v-if="!one" class="share-link-title">{{ c.label }}</h3>
          <ShareQr :text="c.text" :label="qrLabel(c.label)" />
          <div class="share-uri">
            <pre v-if="shown.has(configAt(i))" class="share-conf" tabindex="0" :aria-label="c.filename" data-test="share-conf">{{ c.text }}</pre>
            <div class="share-uri-actions">
              <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" data-test="share-download" @click="downloadText(c.filename, c.text)">{{ t('listeners.share.config.download') }}</button>
              <button type="button" class="ui-btn ui-btn--small" data-test="share-copy" @click="copy(configAt(i), c.text)">{{ t('listeners.share.copy') }}</button>
              <button type="button" class="ui-btn ui-btn--small" :aria-pressed="shown.has(configAt(i))" data-test="share-show" @click="toggle(configAt(i))">
                {{ shown.has(configAt(i)) ? t('listeners.share.hide') : t('listeners.share.show') }}
              </button>
              <span class="share-copied" role="status" aria-live="polite">
                {{ copied === configAt(i) ? t('listeners.share.copied') : copyFailed === configAt(i) ? t('listeners.share.copyFailed') : '' }}
              </span>
            </div>
          </div>
        </section>

        <ul v-if="result.unsupported.length" class="share-unsupported" data-test="share-unsupported">
          <li v-for="(u, i) in result.unsupported" :key="i">
            <strong v-if="u.label">{{ u.label }}</strong>
            <code v-if="u.protocol">{{ u.protocol }}</code>
            {{ reasonText(u.reason) }}
          </li>
        </ul>
      </template>

      <div class="share-actions">
        <button type="button" class="ui-btn" data-test="share-close" @click="emit('close')">{{ t('listeners.share.close') }}</button>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.share-choices {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.share-choices-label {
  flex-basis: 100%;
}

.share-choice {
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
}

/* The one shown has a mark as well as a tint. */
.share-choice[aria-pressed='true']::before {
  content: '';
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}

.share-dialog {
  --btn-bg: var(--bg-elevated);
  margin: auto;
  width: min(92vw, 30rem);
  max-height: 90vh;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-card);
}

.share-dialog::backdrop {
  background: var(--scrim);
  backdrop-filter: blur(2px);
}

.share {
  display: flex;
  flex-direction: column;
  gap: 14px;
  --share-pad: 24px;
  padding: var(--share-pad);
  padding-bottom: 0;
}

.share-title {
  font-size: 1.05rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.share-note,
.share-help,
.share-empty {
  font-size: 0.78rem;
  line-height: 1.45;
  color: var(--text-muted);
}

.share-help--bad,
.share-error {
  color: var(--danger);
}

.share-error {
  font-size: 0.82rem;
}

.share-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 8rem;
  gap: 12px;
}

.share-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.share-label {
  font-size: 0.78rem;
  font-weight: 500;
  color: var(--text-secondary);
}

/* The forms' input look (FieldShell's), which only loads inside a form. */
.share-input {
  width: 100%;
  min-width: 0;
  min-height: 40px;
  padding: 8px 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.82rem;
  transition: border-color 0.2s;
}

.share-input[aria-invalid='true'] {
  border-color: var(--danger-border);
}

.share-check {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-height: 44px;
  font-size: 0.85rem;
}

.share-check input {
  margin-top: 3px;
}

.share-check small {
  display: block;
}

.share-status {
  min-height: 1em;
  font-size: 0.78rem;
  color: var(--text-muted);
}

.share-link {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}

.share-link-title {
  align-self: flex-start;
  font-family: var(--font-mono);
  font-size: 0.82rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.share-uri {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  min-width: 0;
}

.share-uri-input {
  font-family: var(--font-mono);
  font-size: 0.78rem;
}

.share-conf {
  margin: 0;
  padding: 10px 12px;
  overflow-x: auto;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 0.75rem;
  line-height: 1.5;
}

.share-uri-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.share-copied {
  font-size: 0.78rem;
  color: var(--text-secondary);
}

.share-link > .share-help {
  align-self: flex-start;
}

.share-unsupported {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 14px 0 0 1.1rem;
  border-top: 1px solid var(--border);
  font-size: 0.82rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

/* Pinned to the dialog's bottom edge while the links above scroll. */
.share-actions {
  position: sticky;
  bottom: 0;
  display: flex;
  justify-content: flex-end;
  margin: 0 calc(var(--share-pad) * -1);
  padding: 12px var(--share-pad);
  border-top: 1px solid var(--border);
  background: var(--bg-surface);
}

@media (max-width: 480px) {
  .share {
    --share-pad: 16px;
  }

  .share-fields {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 768px), (pointer: coarse) {
  .share-input,
  .share-uri-actions .ui-btn,
  .share-actions .ui-btn {
    min-height: 44px;
  }
}
</style>
