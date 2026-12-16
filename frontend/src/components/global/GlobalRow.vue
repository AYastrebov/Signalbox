<script setup lang="ts">
// One singleton entry on the Global page (specs/27-protocol-forms.md, "Stage 4", Global): the
// limits, each on its line, or the selection cache's file, with its source unless the panel has it. A panel row shows Edit
// and its More menu (row-menu.ts); a YAML editor row offers Adopt, and the page then offers no
// form of its own, since shoes allows one across every file (src/config/validate.rs:157, :167
// at v0.3.7); a main.yaml row is read-only. Unnamed and one of a kind, so its card's title says what it is, and there's no Up or Down.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import ActionMenu from '../common/ActionMenu.vue'
import EntryRowDraft from '../config/EntryRowDraft.vue'
import { rowMenuItems, type RowMenuAction } from '../config/row-menu'
import type { EntryAction, EntryItem } from '../../composables/useEntriesPage'
import type { LimitLine } from './global-info'

export interface GlobalItem extends EntryItem {
  key: string
  /** What it says in one line where there are no `lines`. */
  summary: string
  lines: LimitLine[]
  /** A panel row whose form this page edits (the cache's is its switch, so it has none). */
  editable: boolean
}

const props = defineProps<{ item: GlobalItem; selected: boolean; adoptable: boolean; busy: boolean }>()
const emit = defineEmits<{ action: [EntryAction] }>()
const { t } = useI18n()

const row = computed(() => props.item.row)
const panel = computed(() => row.value.source === 'panel')
const disabled = computed(() => panel.value && row.value.enabled === false)
const menu = computed(() => rowMenuItems(t, { off: disabled.value }))
const choose = (a: RowMenuAction) => emit('action', a as EntryAction)
</script>

<template>
  <li class="global-row" :class="{ 'global-row--selected': selected, 'global-row--off': disabled }" :aria-current="selected ? 'true' : undefined" data-test="global-row">
    <div v-if="!panel || disabled" class="global-head">
      <span v-if="!panel" class="global-chip" :data-source="row.source" data-test="global-source">{{ t(`listeners.source.${row.source}`) }}</span>
      <span v-if="disabled" class="global-chip" data-test="global-disabled"><span class="off-shape" aria-hidden="true" />{{ t('listeners.disabled') }}</span>
    </div>
    <dl v-if="item.lines.length" class="global-lines" data-test="global-summary">
      <div v-for="line in item.lines" :key="line.label" class="global-line">
        <dt>{{ line.label }}</dt>
        <dd>{{ line.value }}</dd>
      </div>
    </dl>
    <p v-else class="global-summary" data-test="global-summary">{{ item.summary }}</p>

    <EntryRowDraft v-if="panel && item.draft" :label="item.label" :busy="busy" @resume="emit('action', 'resumeDraft')" @discard="emit('action', 'discardDraft')" />
    <div v-if="panel && item.editable" class="global-actions" role="group" :aria-label="t('listeners.actions.label', { name: item.label })">
      <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="busy" data-test="action-edit" @click="emit('action', 'edit')">{{ t('listeners.actions.edit') }}</button>
      <ActionMenu :name="item.label" :items="menu" :disabled="busy" @select="choose" />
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
  /* The text lines up with the card's; the tint of an open row reaches past it. */
  margin: 0 -14px 0 -17px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  border-left: 3px solid transparent;
}

.global-row:first-child {
  margin-top: -10px;
}

.global-row:last-child {
  margin-bottom: -10px;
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

.global-lines {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(17rem, 100%), 1fr));
  gap: 0 2.5rem;
  margin: 0 0 8px;
}

.global-line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  padding: 5px 0;
  border-bottom: 1px solid var(--border);
  font-size: 0.82rem;
}

.global-line dt {
  color: var(--text-secondary);
}

.global-line dd {
  margin: 0;
  flex: none;
  max-width: 65%;
  font-family: var(--font-mono);
  font-size: 0.8rem;
  color: var(--text-primary);
  text-align: right;
  overflow-wrap: anywhere;
}

.global-row--off :is(.global-summary, .global-line dt, .global-line dd) {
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
</style>
