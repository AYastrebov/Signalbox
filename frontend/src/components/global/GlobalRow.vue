<script setup lang="ts">
// One singleton entry on the Global page (specs/27-protocol-forms.md, "Stage 4", Global): the
// limits or the selection cache, with its source and a one-line summary. A panel row opens its
// form; a YAML editor row offers Adopt, and the page then offers no form of its own, since shoes
// allows one across every file (src/config/validate.rs:138, :147 at v0.3.6); a main.yaml row is
// read-only. Unnamed, so it's labelled by kind; one of a kind, so no Up or Down.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import EntryRowDraft from '../config/EntryRowDraft.vue'
import type { EntryAction, EntryItem } from '../../composables/useEntriesPage'

export interface GlobalItem extends EntryItem {
  key: string
  summary: string
  /** A panel row whose form this page edits (the cache's is its switch, so it has none). */
  editable: boolean
}

const props = defineProps<{ item: GlobalItem; selected: boolean; adoptable: boolean; busy: boolean }>()
const emit = defineEmits<{ action: [EntryAction] }>()
const { t } = useI18n()

const row = computed(() => props.item.row)
const panel = computed(() => row.value.source === 'panel')
const disabled = computed(() => panel.value && row.value.enabled === false)
const hintId = computed(() => `global-hint-${props.item.key.replace(/[^a-z0-9]/gi, '-')}`)
</script>

<template>
  <li class="global-row" :class="{ 'global-row--selected': selected, 'global-row--off': disabled }" :aria-current="selected ? 'true' : undefined" data-test="global-row">
    <div class="global-head">
      <span class="global-name">{{ item.label }}</span>
      <span class="global-chip" :data-source="row.source" data-test="global-source">{{ t(`listeners.source.${row.source}`) }}</span>
      <span v-if="disabled" class="global-chip" data-test="global-disabled"><span class="off-shape" aria-hidden="true" />{{ t('listeners.disabled') }}</span>
    </div>
    <p class="global-summary" data-test="global-summary">{{ item.summary }}</p>

    <EntryRowDraft v-if="panel && item.draft" :label="item.label" :busy="busy" @resume="emit('action', 'resumeDraft')" @discard="emit('action', 'discardDraft')" />
    <div v-if="panel && item.editable" class="global-actions" role="group" :aria-label="t('listeners.actions.label', { name: item.label })">
      <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="busy" data-test="action-edit" @click="emit('action', 'edit')">{{ t('listeners.actions.edit') }}</button>
      <button type="button" class="ui-btn ui-btn--small" :disabled="busy" data-test="action-toggle" @click="emit('action', 'toggle')">
        {{ disabled ? t('listeners.actions.enable') : t('listeners.actions.disable') }}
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
      <small v-if="disabled" :id="hintId" class="global-hint">{{ t('listeners.toYamlDisabled') }}</small>
    </div>
    <div v-else-if="row.source === 'custom' && adoptable && row.entry" class="global-actions">
      <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="busy" data-test="action-adopt" @click="emit('action', 'adopt')">
        {{ t('listeners.actions.adopt') }}
      </button>
    </div>
    <p v-if="row.source === 'custom'" class="global-hint">{{ t('global.customHint') }}</p>
    <p v-if="row.source === 'main'" class="global-hint">{{ t('listeners.readOnly') }}</p>
  </li>
</template>

<style scoped>
.global-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
  border-left: 3px solid transparent;
}

.global-row:last-child {
  border-bottom: none;
}

.global-row--selected {
  border-left-color: var(--accent);
  background: var(--accent-glow);
}

.global-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  min-width: 0;
}

.global-name {
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--text-primary);
}

.global-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 0.7rem;
  color: var(--text-secondary);
}

.global-chip[data-source='panel'] {
  border-color: var(--border-accent);
}

.off-shape {
  width: 8px;
  height: 8px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
}

.global-summary {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.76rem;
  line-height: 1.5;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.global-row--off .global-summary {
  color: var(--text-muted);
}

.global-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.global-hint {
  margin: 0;
  font-size: 0.74rem;
  color: var(--text-muted);
}

@media (max-width: 480px) {
  .global-row {
    padding: 12px 8px;
  }
}
</style>
