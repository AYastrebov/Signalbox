<script setup lang="ts">
// API tokens (spec 30): for scripts and agents that manage the hub without a
// browser. A new token is shown once, in this component's state only, until
// Done; nothing stores it.
import { computed, onMounted, shallowRef, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import DataCard from '../common/DataCard.vue'
import SettingsField from './SettingsField.vue'
import ConfirmDestructive from './ConfirmDestructive.vue'
import { useNow } from '../../composables/useNow'
import { useSettingsStore } from '../../stores/settings'
import { formatSince } from '../../utils/format'
import { ApiRequestError } from '../../lib/api-error'
import { confirmSignedOut } from '../../lib/session-expiry'
import { copyText } from '../../lib/clipboard'
import { createToken, listTokens, revokeToken, type ApiToken, type TokenScope } from '../../lib/hub-tokens'

const MAX_NAME = 64

const { t } = useI18n()
const settings = useSettingsStore()
const now = useNow(30_000)
const scopeName = useId()

const tokens = shallowRef<ApiToken[] | null>(null)
const loadError = shallowRef<string | null>(null)
const name = shallowRef('')
const scope = shallowRef<TokenScope>('read')
const busy = shallowRef(false)
const error = shallowRef<string | null>(null)
/** The token just made: shown once, until Done. */
const made = shallowRef<{ name: string; token: string } | null>(null)
const copied = shallowRef<'yes' | 'no' | null>(null)
const revoking = shallowRef<ApiToken | null>(null)

/** A 401 may mean the session ended; then confirmSignedOut() takes us to sign-in. */
async function message(e: unknown, fallback: string): Promise<string | null> {
  if (e instanceof ApiRequestError && e.status === 401 && (await confirmSignedOut())) return null
  return e instanceof ApiRequestError ? e.message : fallback
}

async function load() {
  try {
    tokens.value = await listTokens()
    loadError.value = null
  } catch (e) {
    loadError.value = await message(e, t('settings.tokens.loadFailed'))
  }
}

onMounted(load)

async function create() {
  if (busy.value) return
  error.value = null
  const n = name.value.trim()
  if (!n) {
    error.value = t('settings.tokens.nameRequired')
    return
  }
  busy.value = true
  try {
    const res = await createToken(n, scope.value)
    made.value = { name: res.row.name, token: res.token }
    copied.value = null
    name.value = ''
    tokens.value = [...(tokens.value ?? []), res.row]
  } catch (e) {
    error.value = await message(e, t('settings.tokens.createFailed'))
  } finally {
    busy.value = false
  }
}

async function copy() {
  if (!made.value) return
  copied.value = (await copyText(made.value.token)) ? 'yes' : 'no'
}

function done() {
  made.value = null
  copied.value = null
}

async function revoke() {
  const row = revoking.value
  revoking.value = null
  if (!row) return
  error.value = null
  try {
    await revokeToken(row.id)
    tokens.value = (tokens.value ?? []).filter((r) => r.id !== row.id)
  } catch (e) {
    error.value = await message(e, t('settings.tokens.revokeFailed'))
    await load()
  }
}

const iso = (secs: number) => new Date(secs * 1000).toISOString()
const lastUsed = (r: ApiToken) =>
  r.last_used_at === null
    ? t('settings.tokens.neverUsed')
    : settings.dateFormat === 'relative'
      ? t('settings.tokens.usedAgo', { ago: formatSince(iso(r.last_used_at), now.value) })
      : t('settings.tokens.usedAt', { at: formatSince(iso(r.last_used_at), now.value, settings.dateFormat) })
const scopeLabel = (s: TokenScope) => (s === 'admin' ? t('settings.tokens.scopeAdmin') : t('settings.tokens.scopeRead'))
const empty = computed(() => tokens.value !== null && tokens.value.length === 0)
</script>

<template>
  <DataCard :title="t('settings.tokens.title')">
    <div class="tokens">
      <p class="intro">
        <i18n-t keypath="settings.tokens.intro" scope="global">
          <template #header><code class="intro-code">Authorization: Bearer shp_…</code></template>
        </i18n-t>
      </p>

      <div v-if="made" class="made" role="status" data-test="made">
        <p class="made-title">{{ t('settings.tokens.madeTitle', { name: made.name }) }}</p>
        <p class="made-warning">{{ t('settings.tokens.madeWarning') }}</p>
        <code class="made-token" data-test="token">{{ made.token }}</code>
        <div class="made-actions">
          <button type="button" class="ui-btn ui-btn--tinted" @click="copy">{{ t('settings.tokens.copy') }}</button>
          <button type="button" class="ui-btn" @click="done">{{ t('settings.tokens.done') }}</button>
          <span v-if="copied === 'yes'" class="copied">{{ t('settings.tokens.copied') }}</span>
          <span v-else-if="copied === 'no'" class="copied">{{ t('settings.tokens.copyManually') }}</span>
        </div>
      </div>

      <div v-if="loadError" class="error-text" role="alert">{{ loadError }}</div>
      <p v-else-if="empty" class="empty">{{ t('settings.tokens.empty') }}</p>
      <ul v-else-if="tokens" class="token-list">
        <li v-for="r in tokens" :key="r.id" class="token-row" data-test="token-row">
          <div class="token-main">
            <span class="token-name">{{ r.name }}</span>
            <span class="token-scope" :class="r.scope">{{ scopeLabel(r.scope) }}</span>
          </div>
          <span class="token-used">{{ lastUsed(r) }}</span>
          <button
            type="button"
            class="ui-btn ui-btn--small ui-btn--danger"
            :aria-label="t('settings.tokens.revokeNamed', { name: r.name })"
            @click="revoking = r"
          >
            {{ t('settings.tokens.revoke') }}
          </button>
        </li>
      </ul>

      <form class="create-form" @submit.prevent="create">
        <SettingsField :label="t('settings.tokens.name')" for="token-name" :helper="t('settings.tokens.nameHelper')">
          <input
            v-model="name"
            id="token-name"
            data-test="name"
            type="text"
            autocomplete="off"
            spellcheck="false"
            :maxlength="MAX_NAME"
          />
        </SettingsField>
        <fieldset class="scope">
          <legend class="scope-legend">{{ t('settings.tokens.scope') }}</legend>
          <label class="scope-option">
            <input v-model="scope" type="radio" :name="scopeName" value="read" data-test="scope-read" />
            <span>
              <strong>{{ t('settings.tokens.scopeRead') }}</strong>
              <span class="scope-help">{{ t('settings.tokens.scopeReadHelp') }}</span>
            </span>
          </label>
          <label class="scope-option">
            <input v-model="scope" type="radio" :name="scopeName" value="admin" data-test="scope-admin" />
            <span>
              <strong>{{ t('settings.tokens.scopeAdmin') }}</strong>
              <span class="scope-help">{{ t('settings.tokens.scopeAdminHelp') }}</span>
            </span>
          </label>
        </fieldset>
        <p v-if="error" class="error-text" role="alert">{{ error }}</p>
        <div class="form-actions">
          <button type="submit" class="ui-btn ui-btn--tinted" :disabled="busy">{{ t('settings.tokens.create') }}</button>
        </div>
      </form>
    </div>

    <ConfirmDestructive
      :open="revoking !== null"
      :title="t('settings.tokens.revokeTitle')"
      :description="t('settings.tokens.revokeDescription', { name: revoking?.name ?? '' })"
      :confirm-text="revoking?.name ?? ''"
      @confirm="revoke"
      @cancel="revoking = null"
    />
  </DataCard>
</template>

<style scoped>
.tokens {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.intro,
.empty {
  font-size: 0.82rem;
  line-height: 1.55;
  color: var(--text-secondary);
  max-width: 60ch;
}

.intro-code {
  font-family: var(--font-mono);
  font-size: 0.92em;
  color: var(--text-primary);
}

.made {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px 16px;
  border: 1px solid var(--border-accent);
  border-radius: var(--radius);
  background: var(--accent-glow);
}

.made-title {
  font-weight: 600;
  color: var(--text-primary);
}

.made-warning {
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.made-token {
  font-family: var(--font-mono);
  font-size: 0.8rem;
  color: var(--text-primary);
  overflow-wrap: anywhere;
  user-select: all;
}

.made-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.copied {
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.token-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--border);
}

.token-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}

.token-main {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.token-name {
  font-family: var(--font-mono);
  font-size: 0.82rem;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.token-scope {
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font-size: 0.7rem;
  color: var(--text-secondary);
}

.token-scope.admin {
  border-color: var(--warning);
  color: var(--warning);
}

.token-used {
  font-size: 0.78rem;
  color: var(--text-muted);
  white-space: nowrap;
}

.create-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 420px;
}

.scope {
  display: flex;
  flex-direction: column;
  gap: 10px;
  border: 0;
  padding: 0;
  margin: 0;
}

.scope-legend {
  margin-bottom: 6px;
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.scope-option {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  font-size: 0.85rem;
  color: var(--text-primary);
  cursor: pointer;
}

.scope-option input {
  margin-top: 3px;
}

.scope-help {
  display: block;
  font-size: 0.78rem;
  color: var(--text-secondary);
}

.error-text {
  font-size: 0.8rem;
  color: var(--danger);
}

.form-actions {
  display: flex;
}

@media (max-width: 540px) {
  .token-row {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  .token-used {
    grid-column: 1;
    grid-row: 2;
  }
}

@media (max-width: 768px), (pointer: coarse) {
  .scope-option {
    min-height: 44px;
    align-items: center;
  }
}
</style>
