<script lang="ts">
/** How long the private key must stay still before its public key is fetched. */
export const PUBLIC_KEY_DEBOUNCE_MS = 400
/** How long "Copied" stays before the copy button reads "Copy" again. */
export const COPIED_RESET_MS = 3000

/**
 * A short, non-cryptographic fingerprint of a key (two FNV-1a passes), so this component can
 * tell "the same key as before" without holding the private key itself.
 */
export function keyFingerprint(key: string): string {
  let a = 0x811c9dc5
  let b = 0x01000193 ^ key.length
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193)
    b = Math.imul(b ^ c, 0x5bd1e995)
  }
  return `${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}:${key.length}`
}
</script>

<script setup lang="ts">
// The public key for a stored Reality or WireGuard private key (Ruling R10: the entry keeps only
// `private_key`). Derived by the hub (generate/reality-public-key or wireguard-public-key),
// debounced, never refetched for an unchanged key; a pair the generator just returned is used
// as is. It keeps only the
// public half and the fingerprint of the key it belongs to.
import { onScopeDispose, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHubEntries } from '../../composables/useHubEntries'
import { copyText } from '../../lib/clipboard'

const props = defineProps<{
  privateKey: string
  /** The pair the generator returned (the private half as a fingerprint), so it needn't be derived again. */
  primed?: { fingerprint: string; publicKey: string } | null
  /** Which key it is: Reality (base64url) or WireGuard (base64). */
  kind?: 'reality' | 'wireguard'
}>()

const { t } = useI18n()
const { generate } = useHubEntries()

const publicKey = shallowRef<string | null>(null)
const error = shallowRef<string | null>(null)
const copied = shallowRef<'idle' | 'copied' | 'failed'>('idle')
const status = shallowRef('')
let derivedFor: string | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let copiedTimer: ReturnType<typeof setTimeout> | undefined
let seq = 0

async function derive(key: string) {
  const mine = ++seq
  try {
    const out = await generate(props.kind === 'wireguard' ? 'wireguard-public-key' : 'reality-public-key', { private_key: key })
    if (mine !== seq) return
    publicKey.value = out.public_key ?? null
    error.value = null
    status.value = publicKey.value ? t('forms.publicKey.ready') : ''
  } catch (e) {
    if (mine !== seq) return
    publicKey.value = null
    error.value = e instanceof Error && e.message ? e.message : t('forms.publicKey.failed')
  }
}

function resetCopied() {
  clearTimeout(copiedTimer)
  copied.value = 'idle'
}

watch(
  () => [props.privateKey, props.primed] as const,
  ([key, primed]) => {
    const fp = key ? keyFingerprint(key) : ''
    const isPrimed = !!key && primed?.fingerprint === fp
    if (fp === derivedFor && !(isPrimed && publicKey.value !== primed?.publicKey)) return
    clearTimeout(timer)
    derivedFor = fp
    seq++
    resetCopied()
    error.value = null
    status.value = ''
    if (!key) {
      publicKey.value = null
    } else if (isPrimed) {
      publicKey.value = primed!.publicKey
      status.value = t('forms.publicKey.ready')
    } else {
      publicKey.value = null
      timer = setTimeout(() => void derive(key), PUBLIC_KEY_DEBOUNCE_MS)
    }
  },
  { immediate: true },
)
onScopeDispose(() => {
  clearTimeout(timer)
  clearTimeout(copiedTimer)
})

async function copy() {
  if (!publicKey.value) return
  resetCopied()
  copied.value = (await copyText(publicKey.value)) ? 'copied' : 'failed'
  status.value = copied.value === 'copied' ? t('forms.publicKey.copied') : t('forms.publicKey.copyFailed')
  copiedTimer = setTimeout(() => {
    copied.value = 'idle'
    status.value = ''
  }, COPIED_RESET_MS)
}
</script>

<template>
  <div class="public-key-host">
    <div v-if="privateKey" class="public-key" data-public-key>
      <span class="public-key-label">{{ t('forms.publicKey.label') }}</span>
      <div v-if="publicKey" class="public-key-row">
        <code class="public-key-value">{{ publicKey }}</code>
        <button type="button" class="ui-btn ui-btn--small" :aria-label="t('forms.publicKey.copy')" data-copy @click="copy">
          {{ copied === 'copied' ? t('forms.publicKey.copied') : t('forms.publicKey.copyShort') }}
        </button>
      </div>
      <p v-else-if="error" class="public-key-error">{{ error }}</p>
      <p v-else class="public-key-pending">{{ t('forms.publicKey.pending') }}</p>
      <p class="public-key-help">{{ t('forms.publicKey.help') }}</p>
      <p v-if="copied === 'failed'" class="public-key-status">{{ t('forms.publicKey.copyFailed') }}</p>
    </div>
    <p class="visually-hidden" aria-live="polite" data-public-key-status>{{ status }}</p>
  </div>
</template>

<style scoped>
/* No box of its own: an empty host adds no grid row, and the live region is out of flow. */
.public-key-host {
  display: contents;
}


.public-key {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 10px 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.public-key-label {
  font-size: 0.8rem;
  font-weight: 500;
  color: var(--text-secondary);
}

.public-key-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.public-key-value {
  flex: 1 1 0;
  min-width: 0;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.public-key-error {
  font-size: 0.78rem;
  color: var(--danger);
  overflow-wrap: anywhere;
}

.public-key-pending,
.public-key-help,
.public-key-status {
  font-size: 0.75rem;
  color: var(--text-muted);
}
</style>
