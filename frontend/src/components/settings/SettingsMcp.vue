<script setup lang="ts">
// The hub's MCP server (spec 30): its switch, where it answers, and a client
// config to copy. The snippet holds a placeholder, never a token.
import { computed, onMounted, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import DataCard from '../common/DataCard.vue'
import { ApiRequestError } from '../../lib/api-error'
import { confirmSignedOut } from '../../lib/session-expiry'
import { copyText } from '../../lib/clipboard'
import { getMcp, setMcp, type McpSetting } from '../../lib/hub-tokens'

const { t } = useI18n()

const setting = shallowRef<McpSetting | null>(null)
const error = shallowRef<string | null>(null)
const busy = shallowRef(false)
const copied = shallowRef<'yes' | 'no' | null>(null)

async function message(e: unknown, fallback: string): Promise<string | null> {
  if (e instanceof ApiRequestError && e.status === 401 && (await confirmSignedOut())) return null
  return e instanceof ApiRequestError ? e.message : fallback
}

onMounted(async () => {
  try {
    setting.value = await getMcp()
  } catch (e) {
    error.value = await message(e, t('settings.mcp.loadFailed'))
  }
})

async function toggle(on: boolean) {
  if (busy.value) return
  busy.value = true
  error.value = null
  try {
    setting.value = await setMcp(on)
  } catch (e) {
    error.value = await message(e, t('settings.mcp.saveFailed'))
  } finally {
    busy.value = false
  }
}

const url = computed(() => (setting.value ? `${window.location.origin}${setting.value.path}` : ''))
const snippet = computed(() =>
  JSON.stringify(
    { mcpServers: { shoes: { type: 'http', url: url.value, headers: { Authorization: 'Bearer <API token>' } } } },
    null,
    2,
  ),
)

async function copy() {
  copied.value = (await copyText(snippet.value)) ? 'yes' : 'no'
}
</script>

<template>
  <DataCard :title="t('settings.mcp.title')">
    <div class="mcp">
      <p class="intro">{{ t('settings.mcp.intro') }}</p>
      <p v-if="error" class="error-text" role="alert">{{ error }}</p>
      <template v-if="setting">
        <label class="switch">
          <input
            type="checkbox"
            data-test="mcp-switch"
            :checked="setting.enabled"
            :disabled="busy"
            @change="toggle(($event.target as HTMLInputElement).checked)"
          />
          <span>{{ t('settings.mcp.enable') }}</span>
        </label>
        <div v-if="setting.enabled" class="details" data-test="mcp-details">
          <p class="label">{{ t('settings.mcp.endpoint') }}</p>
          <code class="url" data-test="mcp-url">{{ url }}</code>
          <p class="label">{{ t('settings.mcp.snippet') }}</p>
          <pre class="snippet" data-test="mcp-snippet">{{ snippet }}</pre>
          <div class="actions">
            <button type="button" class="ui-btn ui-btn--small" @click="copy">{{ t('settings.mcp.copy') }}</button>
            <span v-if="copied === 'yes'" class="note" role="status">{{ t('settings.tokens.copied') }}</span>
            <span v-else-if="copied === 'no'" class="note" role="status">{{ t('settings.mcp.copyManually') }}</span>
          </div>
          <p class="note">
            <i18n-t keypath="settings.mcp.notes" scope="global">
              <template #placeholder><code class="url">&lt;API token&gt;</code></template>
            </i18n-t>
          </p>
        </div>
      </template>
    </div>
  </DataCard>
</template>

<style scoped>
/* min-width: 0 lets the snippet scroll inside the card instead of widening it. */
.mcp {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.intro,
.note {
  font-size: 0.82rem;
  line-height: 1.55;
  color: var(--text-secondary);
  max-width: 60ch;
}

.switch {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 0.88rem;
  color: var(--text-primary);
  cursor: pointer;
}

.details {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.label {
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.url {
  font-family: var(--font-mono);
  font-size: 0.8rem;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.snippet {
  margin: 0;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-primary);
  font-family: var(--font-mono);
  font-size: 0.76rem;
  line-height: 1.5;
  color: var(--text-primary);
  overflow-x: auto;
  max-width: 100%;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.error-text {
  font-size: 0.8rem;
  color: var(--danger);
}

@media (max-width: 768px), (pointer: coarse) {
  .switch {
    min-height: 44px;
  }
}
</style>
