<script setup lang="ts">
// The selection cache as a switch (specs/27-protocol-forms.md, "Stage 4", Global): off is no
// entry, on is `{cache_file_path: <data dir>/selections.json}`. The cache holds only selector
// picks, with an owner-only `<file>.lock` beside it (src/control/store.rs:8-16, :61-67 at
// v0.3.6). A file of the operator's own is shown and kept, and can be changed under More
// options; a relative one is read from the config dir, where the hub runs shoes. Any change,
// on and off included, restarts shoes: it refuses to reload one (control/runtime.rs:195-200).
// The page reviews each change; this only asks for it.
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { cacheFileRules } from '../../forms/global-rules'
import { CACHE_FILE_NAME } from '../../forms/registry/global'
import type { EntryRow, HubDirs } from '../../types/hub'
import { resolvedPath } from '../certificates/certificate-info'
import FieldShell from '../forms/FieldShell.vue'

type Obj = Record<string, unknown>

const props = defineProps<{
  /** The panel's cache row, if it has one. */
  row: EntryRow | null
  dirs: HubDirs | null
  /** Every DNS group from all sources: a fake IP state file can't be the cache. */
  dnsGroups: Map<string, Obj>
  busy: boolean
  /** The hub check's refusal of the last change. */
  refused: string[]
}>()
const emit = defineEmits<{ on: [path: string]; off: []; path: [path: string] }>()
const { t } = useI18n()

const on = computed(() => !!props.row && props.row.enabled !== false)
const rowPath = computed(() => (typeof props.row?.entry?.cache_file_path === 'string' ? props.row.entry.cache_file_path : null))
/** The file turning it on writes: the hub's data dir, or the config dir without one. */
const proposal = computed(() => (props.dirs ? `${props.dirs.data.replace(/\/+$/, '')}/${CACHE_FILE_NAME}` : CACHE_FILE_NAME))
const current = computed(() => rowPath.value ?? proposal.value)

const text = shallowRef(current.value)
watch(current, (v) => (text.value = v))
// A file of the operator's own opens on show.
const moreOpen = shallowRef(rowPath.value !== null && rowPath.value !== proposal.value)

const problems = computed(() => cacheFileRules({ cache_file_path: text.value }, { dnsGroups: props.dnsGroups, configDir: props.dirs?.config }))
const resolved = computed(() => resolvedPath(text.value, props.dirs))
const shown = computed(() => (resolved.value ? t('global.summary.resolved', { path: text.value, resolved: resolved.value }) : text.value))
const changed = computed(() => text.value !== current.value)

function toggle() {
  if (on.value) emit('off')
  else emit('on', text.value)
}
</script>

<template>
  <div class="cache">
    <button
      type="button"
      role="switch"
      class="cache-toggle"
      :aria-checked="on ? 'true' : 'false'"
      aria-describedby="cache-state cache-restart"
      :disabled="busy || (!on && problems.length > 0)"
      data-test="cache-switch"
      @click="toggle"
    >
      <span class="cache-track" :class="{ 'cache-track--on': on }" aria-hidden="true"><span class="cache-thumb" /></span>
      <span class="cache-label">{{ t('global.cache.switch') }}</span>
      <span class="cache-mark" aria-hidden="true">{{ on ? t('forms.control.on') : t('forms.control.off') }}</span>
    </button>
    <p id="cache-state" class="cache-note">{{ on ? t('global.cache.isOn', { path: shown }) : t('global.cache.isOff', { path: shown }) }}</p>
    <p id="cache-restart" class="cache-note cache-note--muted">{{ t('global.cache.restart') }}</p>

    <div v-if="refused.length" class="cache-refused" role="alert" data-test="cache-refused">
      <p>{{ t('listeners.form.refused') }}</p>
      <ul>
        <li v-for="(m, i) in refused" :key="i">{{ m }}</li>
      </ul>
    </div>

    <details class="cache-more" :open="moreOpen" data-test="cache-more" @toggle="moreOpen = ($event.target as HTMLDetailsElement).open">
      <summary class="cache-more-summary">{{ t('forms.more') }}</summary>
      <div class="cache-more-body">
        <FieldShell path="cache_file_path" :label="t('forms.field.cacheFilePath')" :help="t('forms.help.cacheFilePath')" :problems="problems" :submitted="false">
          <template #default="{ id, describedby, invalid }">
            <input
              :id="id"
              v-model="text"
              class="form-input"
              type="text"
              :aria-describedby="describedby"
              :aria-invalid="invalid"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              data-test="cache-path"
            />
            <p v-if="resolved" class="cache-resolved">{{ t('global.cache.resolved', { path: resolved }) }}</p>
          </template>
        </FieldShell>
        <div v-if="on" class="cache-actions">
          <button type="button" class="ui-btn ui-btn--tinted ui-btn--small" :disabled="busy || !changed || problems.length > 0" data-test="cache-save" @click="emit('path', text)">
            {{ t('global.cache.save') }}
          </button>
          <button v-if="changed" type="button" class="ui-btn ui-btn--small" :disabled="busy" data-test="cache-reset" @click="text = current">{{ t('global.cache.reset') }}</button>
        </div>
      </div>
    </details>
  </div>
</template>

<style scoped>
.cache {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.cache-toggle {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 44px;
  padding: 6px 0;
  border: none;
  background: none;
  color: var(--text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.cache-toggle:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.cache-toggle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}

.cache-track {
  position: relative;
  flex: none;
  width: 40px;
  height: 22px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-elevated);
  transition: background 0.15s ease;
}

.cache-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--text-muted);
  transition: transform 0.15s ease;
}

.cache-track--on {
  border-color: var(--accent);
  background: var(--accent-glow);
}

.cache-track--on .cache-thumb {
  background: var(--accent);
  transform: translateX(18px);
}

@media (prefers-reduced-motion: reduce) {
  .cache-track,
  .cache-thumb {
    transition: none;
  }
}

.cache-label {
  flex: 1 1 auto;
  font-size: 0.9rem;
  font-weight: 500;
}

.cache-mark {
  flex: none;
  font-family: var(--font-mono);
  font-size: 0.75rem;
  color: var(--text-secondary);
}

.cache-note {
  margin: 0;
  font-size: 0.82rem;
  line-height: 1.5;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.cache-note--muted {
  color: var(--text-muted);
}

.cache-refused {
  padding: 10px 12px;
  border: 1px solid var(--danger-border);
  border-radius: var(--radius-sm);
  background: var(--danger-tint);
  color: var(--danger);
  font-size: 0.82rem;
  overflow-wrap: anywhere;
}

.cache-refused ul {
  margin: 4px 0 0;
  padding-left: 1.1rem;
}

.cache-more {
  min-width: 0;
  border-top: 1px solid var(--border);
  padding-top: 4px;
}

.cache-more-summary {
  display: flex;
  align-items: center;
  min-height: 44px;
  font-size: 0.82rem;
  font-weight: 500;
  color: var(--text-secondary);
  cursor: pointer;
}

.cache-more-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-top: 8px;
}

.cache-resolved {
  margin: 6px 0 0;
  font-family: var(--font-mono);
  font-size: 0.75rem;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.cache-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
