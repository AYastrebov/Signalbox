<script lang="ts">
/** How long the private key must stay still before its public key is fetched. */
export const PUBLIC_KEY_DEBOUNCE_MS = 400
</script>

<script setup lang="ts">
// The Reality public key for a stored private key (Ruling R10: the entry keeps only
// `private_key`). Derived by the hub (generate/reality-public-key), debounced, never refetched
// for an unchanged key; a key the generator just returned with its pair is used as is.
import { onScopeDispose, shallowRef, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHubEntries } from '../../composables/useHubEntries'
import { copyText } from '../../lib/clipboard'

const props = defineProps<{
  privateKey: string
  /** The pair the generator returned, so it needn't be derived again. */
  primed?: { privateKey: string; publicKey: string } | null
}>()

const { t } = useI18n()
const { generate } = useHubEntries()
const id = useId()

const publicKey = shallowRef<string | null>(null)
const error = shallowRef<string | null>(null)
const copied = shallowRef<'idle' | 'copied' | 'failed'>('idle')
let derivedFor: string | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let seq = 0

async function derive(key: string) {
  const mine = ++seq
  try {
    const out = await generate('reality-public-key', { private_key: key })
    if (mine !== seq) return
    publicKey.value = out.public_key ?? null
    error.value = null
  } catch (e) {
    if (mine !== seq) return
    publicKey.value = null
    error.value = e instanceof Error && e.message ? e.message : t('forms.publicKey.failed')
  }
}

watch(
  () => [props.privateKey, props.primed] as const,
  ([key, primed]) => {
    const isPrimed = !!key && primed?.privateKey === key
    if (key === derivedFor && !(isPrimed && publicKey.value !== primed?.publicKey)) return
    clearTimeout(timer)
    derivedFor = key
    seq++
    copied.value = 'idle'
    error.value = null
    if (!key) {
      publicKey.value = null
    } else if (isPrimed) {
      publicKey.value = primed!.publicKey
    } else {
      publicKey.value = null
      timer = setTimeout(() => void derive(key), PUBLIC_KEY_DEBOUNCE_MS)
    }
  },
  { immediate: true },
)
onScopeDispose(() => clearTimeout(timer))

async function copy() {
  if (publicKey.value) copied.value = (await copyText(publicKey.value)) ? 'copied' : 'failed'
}
</script>

<template>
  <div v-if="privateKey" class="public-key" data-public-key>
    <span :id="`${id}-label`" class="public-key-label">{{ t('forms.publicKey.label') }}</span>
    <div v-if="publicKey" class="public-key-row">
      <code class="public-key-value" :aria-labelledby="`${id}-label`">{{ publicKey }}</code>
      <button type="button" class="ui-btn ui-btn--small" :aria-label="t('forms.publicKey.copy')" @click="copy">
        {{ copied === 'copied' ? t('forms.publicKey.copied') : t('forms.publicKey.copyShort') }}
      </button>
    </div>
    <p v-else-if="error" class="public-key-error">{{ error }}</p>
    <p v-else class="public-key-pending">{{ t('forms.publicKey.pending') }}</p>
    <p class="public-key-help">{{ t('forms.publicKey.help') }}</p>
    <p class="public-key-status" aria-live="polite">{{ copied === 'failed' ? t('forms.publicKey.copyFailed') : '' }}</p>
  </div>
</template>

<style scoped>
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
