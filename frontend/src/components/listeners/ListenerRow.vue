<script setup lang="ts">
// One listener in the list: its controller name, source, protocol layers, address and live
// connections, with the actions its source allows. Panel rows show Edit and put the rest behind
// their More menu (row-menu.ts); a WireGuard listener has Clients instead of Share (spec 32); YAML editor rows offer Adopt; main.yaml rows are read-only.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import ActionMenu from '../common/ActionMenu.vue'
import EntryRowDraft from '../config/EntryRowDraft.vue'
import { listenerMenuItems, type ListenerMenuAction } from '../config/row-menu'
import { hasPaths, sharedBy } from '../../forms/user-sharing'
import { isWireguardListener } from '../../forms/wireguard-clients'
import type { EntryRow } from '../../types/hub'

export interface ListenerItem {
  key: string
  row: EntryRow
  /** A draft of the row in this browser: the row shows its marker. */
  draft?: boolean
  /** How every page names it: `name`, else where it listens and its layers (`useLabel`). */
  label: string
  named: boolean
  /** The controller's name: `name`, or the default it gets by position (`inbound-N`). */
  controlName?: string
  layers: string
  address: string
  connections: number
  /** Panel rows: whether it can move up or down among them. */
  canUp: boolean
  canDown: boolean
}

export type ListenerAction = 'edit' | 'toggle' | 'up' | 'down' | 'delete' | 'toYaml' | 'adopt' | 'resumeDraft' | 'discardDraft' | 'share' | 'clients' | 'users'

const props = defineProps<{ item: ListenerItem; selected: boolean; adoptable: boolean; busy: boolean; /** The hub makes share links (`share-links`): a server row offers Share. */ shareable?: boolean; /** The hub keeps WireGuard clients (`wireguard-clients`). */ clients?: boolean; /** The hub has users (`users`): a row can be shared with them. */ users?: boolean }>()
const emit = defineEmits<{ action: [ListenerAction] }>()
const { t } = useI18n()

const row = computed(() => props.item.row)
const panel = computed(() => row.value.source === 'panel')
const disabled = computed(() => panel.value && row.value.enabled === false)
const clients = computed(() => !!props.clients && isWireguardListener(row.value.entry))
/** Its users' ports: they have copies of it, and it doesn't run itself. */
const ports = computed(() => row.value.user_ports)
const share = computed(() => !!props.shareable && row.value.kind === 'server' && !clients.value && !ports.value && !hasPaths(row.value))
const users = computed(() => (!props.users || !panel.value ? null : row.value.users !== undefined ? 'shared' : sharedBy(row.value.entry) ? 'unshared' : null))
const menu = computed(() => listenerMenuItems(t, { off: disabled.value, moves: { up: props.item.canUp, down: props.item.canDown }, share: share.value, users: users.value }))
const choose = (a: ListenerMenuAction) => emit('action', a as ListenerAction)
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
    <!-- An unnamed listener's name is already its address and layers. -->
    <p v-if="item.layers || item.address || row.users !== undefined" class="listener-meta">
      <span v-if="item.layers && item.named" class="listener-layers" data-test="listener-layers">{{ item.layers }}</span>
      <span v-if="ports" class="listener-address" data-test="listener-ports">{{ t('listeners.users.portRange', { ...ports }) }}</span>
      <span v-else-if="item.address && item.named" class="listener-address">{{ item.address }}</span>
      <span v-if="!disabled && row.kind === 'server'" class="listener-conns">{{ t('listeners.connections', { n: item.connections }, item.connections) }}</span>
      <span v-if="row.users !== undefined" class="listener-users" data-test="listener-users">{{ t('listeners.users.count', { n: row.users }, row.users) }}</span>
    </p>

    <EntryRowDraft v-if="panel && item.draft" :label="item.label" :busy="busy" @resume="emit('action', 'resumeDraft')" @discard="emit('action', 'discardDraft')" />
    <div v-if="panel" class="listener-actions" role="group" :aria-label="t('listeners.actions.label', { name: item.label })">
      <button type="button" class="ui-btn ui-btn--small" :disabled="busy" data-test="action-edit" @click="emit('action', 'edit')">{{ t('listeners.actions.edit') }}</button>
      <button v-if="clients" type="button" class="ui-btn ui-btn--small" :disabled="busy" data-test="action-clients" @click="emit('action', 'clients')">{{ t('listeners.actions.clients') }}</button>
      <ActionMenu :name="item.label" :items="menu" :disabled="busy" @select="choose" />
    </div>
    <div v-else-if="row.source === 'custom' && adoptable && (row.kind === 'server' || row.kind === 'tun') && row.entry" class="listener-actions">
      <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="busy" data-test="action-adopt" @click="emit('action', 'adopt')">{{ t('listeners.actions.adopt') }}</button>
      <!-- A YAML editor listener runs as written, so it can be shared without adopting it (spec 29). -->
      <button v-if="clients" type="button" class="ui-btn ui-btn--small" :disabled="busy" data-test="action-clients" @click="emit('action', 'clients')">{{ t('listeners.actions.clients') }}</button>
      <button v-if="share" type="button" class="ui-btn ui-btn--small" :disabled="busy" data-test="action-share" @click="emit('action', 'share')">
        {{ t('listeners.actions.share') }}
      </button>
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
