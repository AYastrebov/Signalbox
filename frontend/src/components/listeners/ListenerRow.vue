<script setup lang="ts">
// One listener in the list: its controller name, source, protocol layers, address and live
// connections, with the actions its source allows. Panel rows open their form; YAML editor rows
// offer Adopt; main.yaml rows are read-only.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import EntryRowDraft from '../config/EntryRowDraft.vue'
import type { EntryRow } from '../../types/hub'

export interface ListenerItem {
  key: string
  row: EntryRow
  /** A draft of the row in this browser: the row shows its marker. */
  draft?: boolean
  /** The controller's name: `name`, or the default it gets by position. */
  label: string
  named: boolean
  layers: string
  address: string
  connections: number
  /** Panel rows: whether it can move up or down among them. */
  canUp: boolean
  canDown: boolean
}

export type ListenerAction = 'edit' | 'toggle' | 'up' | 'down' | 'delete' | 'toYaml' | 'adopt' | 'resumeDraft' | 'discardDraft'

const props = defineProps<{ item: ListenerItem; selected: boolean; adoptable: boolean; busy: boolean }>()
const emit = defineEmits<{ action: [ListenerAction] }>()
const { t } = useI18n()

const row = computed(() => props.item.row)
const panel = computed(() => row.value.source === 'panel')
const disabled = computed(() => panel.value && row.value.enabled === false)
const hintId = computed(() => `listener-hint-${props.item.key.replace(/[^a-z0-9]/gi, '-')}`)
</script>

<template>
  <li class="listener" :class="{ 'listener--selected': selected, 'listener--off': disabled }" :aria-current="selected ? 'true' : undefined" data-test="listener-row">
    <div class="listener-head">
      <button v-if="panel" type="button" class="listener-name listener-name--link touch-target" :disabled="busy" @click="emit('action', 'edit')">
        {{ item.label }}
      </button>
      <span v-else class="listener-name">{{ row.entry ? item.label : t('listeners.unreadable') }}</span>
      <span class="listener-source" :data-source="row.source" data-test="listener-source">{{ t(`listeners.source.${row.source}`) }}</span>
      <span v-if="disabled" class="listener-off" data-test="listener-disabled"><span class="off-shape" aria-hidden="true" />{{ t('listeners.disabled') }}</span>
    </div>
    <p v-if="item.layers || item.address" class="listener-meta">
      <span v-if="item.layers" class="listener-layers" data-test="listener-layers">{{ item.layers }}</span>
      <span v-if="item.address" class="listener-address">{{ item.address }}</span>
      <span v-if="!disabled && row.kind === 'server'" class="listener-conns">{{ t('listeners.connections', { n: item.connections }, item.connections) }}</span>
    </p>

    <EntryRowDraft v-if="panel && item.draft" :label="item.label" :busy="busy" @resume="emit('action', 'resumeDraft')" @discard="emit('action', 'discardDraft')" />
    <div v-if="panel" class="listener-actions" role="group" :aria-label="t('listeners.actions.label', { name: item.label })">
      <button type="button" class="ui-btn ui-btn--small" :disabled="busy" data-test="action-edit" @click="emit('action', 'edit')">{{ t('listeners.actions.edit') }}</button>
      <button type="button" class="ui-btn ui-btn--small" :disabled="busy" data-test="action-toggle" @click="emit('action', 'toggle')">
        {{ disabled ? t('listeners.actions.enable') : t('listeners.actions.disable') }}
      </button>
      <button type="button" class="ui-btn ui-btn--small" :disabled="busy || !item.canUp" data-test="action-up" @click="emit('action', 'up')">{{ t('listeners.actions.up') }}</button>
      <button type="button" class="ui-btn ui-btn--small" :disabled="busy || !item.canDown" data-test="action-down" @click="emit('action', 'down')">{{ t('listeners.actions.down') }}</button>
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
      <small v-if="disabled" :id="hintId" class="listener-hint" data-test="to-yaml-hint">{{ t('listeners.toYamlDisabled') }}</small>
    </div>
    <div v-else-if="row.source === 'custom' && adoptable && (row.kind === 'server' || row.kind === 'tun') && row.entry" class="listener-actions">
      <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="busy" data-test="action-adopt" @click="emit('action', 'adopt')">{{ t('listeners.actions.adopt') }}</button>
    </div>
    <p v-else-if="row.source === 'main'" class="listener-hint">{{ t('listeners.readOnly') }}</p>
  </li>
</template>

<style scoped>
.listener {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
  border-left: 3px solid transparent;
}

.listener--selected {
  border-left-color: var(--accent);
  background: var(--accent-glow);
}

.listener-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  min-width: 0;
}

.listener-name {
  font-family: var(--font-mono);
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.listener-name--link {
  padding: 0;
  border: none;
  background: none;
  cursor: pointer;
  text-align: left;
}

.listener-name--link:hover:not(:disabled) {
  color: var(--accent);
  text-decoration: underline;
}

.listener-source,
.listener-off {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 0.7rem;
  color: var(--text-secondary);
}

.listener-source[data-source='panel'] {
  border-color: var(--border-accent);
}

.off-shape {
  width: 8px;
  height: 8px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
}

.listener--off .listener-meta {
  color: var(--text-muted);
}

.listener-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.76rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
  min-width: 0;
}

.listener-layers {
  color: var(--text-primary);
}

.listener-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.listener-hint {
  margin: 0;
  font-size: 0.74rem;
  color: var(--text-muted);
}

/* A phone's card already insets the list: the rows give back some width. */
@media (max-width: 480px) {
  .listener {
    padding: 12px 8px;
  }
}
</style>
