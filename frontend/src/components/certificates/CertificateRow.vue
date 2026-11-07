<script setup lang="ts">
// One certificate source or PEM in the list: its name, kind and source, a one-line summary, and
// the entries that use it, with the actions its source allows. Panel rows open their form;
// YAML editor rows offer Adopt; main.yaml rows are read-only. shoes' controller says nothing
// about certificates, so an ACME row links to Logs, where shoes reports an issuance, a failed
// attempt or a missing cached certificate (src/certificates/acme.rs:533, :730, :1049 at v0.3.6).
// A PEM file offers Reload shoes from every source, since shoes reads it from disk and the hub
// runs it with --no-reload. A files source needs none: shoes watches its files
// (certificates/runtime.rs:335-395). Named, never placed: no Up or Down.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import EntryRowDraft from '../config/EntryRowDraft.vue'
import type { EntryAction } from '../../composables/useEntriesPage'
import type { EntryRow } from '../../types/hub'
import type { UseRef } from '../exits/ExitRow.vue'

export type CertificateAction = EntryAction | 'reload'

export interface CertificateItem {
  key: string
  row: EntryRow
  /** A draft of the row in this browser: the row shows its marker. */
  draft?: boolean
  label: string
  named: boolean
  /** Files, ACME or PEM. */
  kindLabel: string
  summary: string
  usedBy: UseRef[]
  /** A PEM file shoes reads: Reload shoes reads it again. */
  reload: boolean
  /** An ACME source's Logs search. */
  logs: string | null
}

const props = defineProps<{ item: CertificateItem; selected: boolean; adoptable: boolean; busy: boolean }>()
const emit = defineEmits<{ action: [CertificateAction] }>()
const { t } = useI18n()

const row = computed(() => props.item.row)
const panel = computed(() => row.value.source === 'panel')
const disabled = computed(() => panel.value && row.value.enabled === false)
const hintId = computed(() => `certificate-hint-${props.item.key.replace(/[^a-z0-9]/gi, '-')}`)
</script>

<template>
  <li class="group" :class="{ 'group--selected': selected, 'group--off': disabled }" :aria-current="selected ? 'true' : undefined" data-test="certificate-row">
    <div class="group-head">
      <button v-if="panel" type="button" class="certificate-name certificate-name--link touch-target" :disabled="busy" @click="emit('action', 'edit')">{{ item.label }}</button>
      <span v-else class="certificate-name">{{ item.label }}</span>
      <span class="group-chip group-kind" data-test="certificate-kind">{{ item.kindLabel }}</span>
      <span class="group-chip" :data-source="row.source" data-test="certificate-source">{{ t(`listeners.source.${row.source}`) }}</span>
      <span v-if="disabled" class="group-chip" data-test="certificate-disabled"><span class="off-shape" aria-hidden="true" />{{ t('listeners.disabled') }}</span>
    </div>

    <p class="group-summary" data-test="certificate-summary">{{ item.summary }}</p>
    <p v-if="item.logs" class="group-logs">
      <RouterLink :to="item.logs" class="group-link touch-target" data-test="certificate-logs">{{ t('certificates.logs', { name: item.label }) }}</RouterLink>
    </p>

    <p v-if="item.usedBy.length" class="group-used" data-test="certificate-used-by">
      <span class="group-used-label">{{ t('exits.usedBy.label') }}</span>
      <!-- Each user and its comma are one flex item, so the comma sits against the name. -->
      <span v-for="(u, i) in item.usedBy" :key="u.key" class="group-use"
        ><RouterLink v-if="u.to" :to="u.to" class="group-link touch-target">{{ u.text }}</RouterLink><span v-else class="group-use-name">{{ u.text }}</span
        ><template v-if="i < item.usedBy.length - 1">,</template></span
      >
    </p>

    <EntryRowDraft v-if="panel && item.draft" :label="item.label" :busy="busy" @resume="emit('action', 'resumeDraft')" @discard="emit('action', 'discardDraft')" />
    <div v-if="panel" class="group-actions" role="group" :aria-label="t('listeners.actions.label', { name: item.label })">
      <button type="button" class="ui-btn ui-btn--small" :disabled="busy" data-test="action-edit" @click="emit('action', 'edit')">{{ t('listeners.actions.edit') }}</button>
      <button type="button" class="ui-btn ui-btn--small" :disabled="busy" data-test="action-toggle" @click="emit('action', 'toggle')">
        {{ disabled ? t('listeners.actions.enable') : t('listeners.actions.disable') }}
      </button>
      <button v-if="item.reload && !disabled" type="button" class="ui-btn ui-btn--small" :disabled="busy" :aria-label="t('certificates.reload.label', { name: item.label })" data-test="action-reload" @click="emit('action', 'reload')">
        {{ t('certificates.reload.action') }}
      </button>
      <button
        type="button"
        class="ui-btn ui-btn--small"
        :disabled="busy || disabled"
        :aria-describedby="disabled ? hintId : undefined"
        data-test="action-to-yaml"
        @click="emit('action', 'toYaml')"
      >
        {{ t('listeners.actions.toYaml') }}
      </button>
      <button type="button" class="ui-btn ui-btn--small ui-btn--danger" :disabled="busy" data-test="action-delete" @click="emit('action', 'delete')">{{ t('listeners.actions.delete') }}</button>
      <small v-if="disabled" :id="hintId" class="group-hint">{{ t('listeners.toYamlDisabled') }}</small>
    </div>
    <div v-else-if="(row.source === 'custom' && adoptable && row.entry) || item.reload" class="group-actions">
      <button v-if="row.source === 'custom' && adoptable && row.entry" type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="busy" data-test="action-adopt" @click="emit('action', 'adopt')">
        {{ t('listeners.actions.adopt') }}
      </button>
      <button v-if="item.reload" type="button" class="ui-btn ui-btn--small" :disabled="busy" :aria-label="t('certificates.reload.label', { name: item.label })" data-test="action-reload" @click="emit('action', 'reload')">
        {{ t('certificates.reload.action') }}
      </button>
    </div>
    <p v-if="row.source === 'main'" class="group-hint">{{ t('listeners.readOnly') }}</p>
  </li>
</template>

<style scoped>
.group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
  border-left: 3px solid transparent;
}

.group--selected {
  border-left-color: var(--accent);
  background: var(--accent-glow);
}

.group-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  min-width: 0;
}

.certificate-name {
  font-family: var(--font-mono);
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.certificate-name--link {
  padding: 0;
  border: none;
  background: none;
  cursor: pointer;
  text-align: left;
}

.certificate-name--link:hover:not(:disabled) {
  color: var(--accent);
  text-decoration: underline;
}

.group-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 0.7rem;
  color: var(--text-secondary);
}

.group-chip[data-source='panel'] {
  border-color: var(--border-accent);
}

.group-kind {
  color: var(--text-primary);
}

.off-shape {
  width: 8px;
  height: 8px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
}

.group-summary {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.76rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.group--off .group-summary {
  color: var(--text-muted);
}

.group-used {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
  margin: 0;
  font-size: 0.78rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
  min-width: 0;
}

.group-used-label {
  color: var(--text-muted);
}

.group-use-name {
  font-family: var(--font-mono);
}

.group-link {
  color: var(--accent);
  font-family: var(--font-mono);
  text-decoration: none;
}

.group-link:hover {
  text-decoration: underline;
}

.group-logs {
  margin: 0;
  font-size: 0.78rem;
}

.group-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.group-hint {
  margin: 0;
  font-size: 0.74rem;
  color: var(--text-muted);
}

@media (max-width: 480px) {
  .group {
    padding: 12px 8px;
  }
}
</style>
