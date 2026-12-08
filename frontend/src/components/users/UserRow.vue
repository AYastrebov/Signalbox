<script setup lang="ts">
// One user in the list: their state, the last day of access, the note, their config on each shared
// listener, and what can be done with them.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import ActionMenu, { type ActionMenuItem } from '../common/ActionMenu.vue'
import type { User } from '../../types/hub'
import { expiryDay } from './expiry'

export type UserAction = 'edit' | 'toggle' | 'rotate' | 'delete'

const props = defineProps<{
  user: User
  /** The shared listeners that run. */
  running: ReadonlySet<number>
  busy: boolean
}>()
const emit = defineEmits<{ action: [UserAction]; show: [listener: number] }>()
const { t, locale } = useI18n()

const ends = computed(() => {
  const at = props.user.expires_at
  if (at === null) return ''
  const day = expiryDay(at, locale.value)
  return props.user.disabled === 'expired' ? t('users.ended', { day }) : t('users.until', { day })
})
/** Their configs: none to show without a private key. */
const configs = computed(() =>
  props.user.listeners
    .filter((l) => l.has_config)
    .map((l) => ({
      id: l.id,
      off: !props.user.enabled || !props.running.has(l.id),
      listener: l.name ?? `#${l.id}`,
    })),
)
const noConfig = computed(() => props.user.listeners.filter((l) => !l.has_config))

const menu = computed<ActionMenuItem<UserAction>[]>(() => [
  { id: 'toggle', label: props.user.enabled ? t('users.actions.disable') : t('users.actions.enable'), test: 'action-toggle' },
  { id: 'rotate', label: t('users.actions.rotate'), test: 'action-rotate' },
  { id: 'delete', label: t('users.actions.delete'), danger: true, test: 'action-delete' },
])
</script>

<template>
  <li class="user" :class="{ 'user--off': !user.enabled }" data-test="user-row">
    <div class="user-head">
      <span class="user-name">{{ user.name }}</span>
      <span v-if="!user.enabled" class="user-state" data-test="user-state">
        <span class="off-shape" aria-hidden="true" />{{ user.disabled === 'expired' ? t('users.expired') : t('users.disabled') }}
      </span>
      <span v-if="ends" class="user-until" data-test="user-until">{{ ends }}</span>
    </div>
    <p v-if="user.note" class="user-note" data-test="user-note">{{ user.note }}</p>
    <p v-if="noConfig.length" class="user-hint">{{ t('users.noConfig') }}</p>
    <div class="user-actions" role="group" :aria-label="t('users.actions.label', { name: user.name })">
      <button
        v-for="c in configs"
        :key="c.id"
        type="button"
        class="ui-btn ui-btn--small ui-btn--tinted"
        :disabled="busy || c.off"
        :aria-label="configs.length > 1 ? t('users.actions.showOnNamed', { listener: c.listener, name: user.name }) : t('users.actions.showNamed', { name: user.name })"
        data-test="user-show"
        @click="emit('show', c.id)"
      >
        {{ configs.length > 1 ? t('users.actions.showOn', { listener: c.listener }) : t('users.actions.show') }}
      </button>
      <button type="button" class="ui-btn ui-btn--small" :disabled="busy" :aria-label="t('users.actions.editNamed', { name: user.name })" data-test="user-edit" @click="emit('action', 'edit')">
        {{ t('users.actions.edit') }}
      </button>
      <ActionMenu :name="user.name" :items="menu" :disabled="busy" @select="emit('action', $event)" />
    </div>
  </li>
</template>

<style scoped>
.user {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 14px 0;
  border-bottom: 1px solid var(--border);
}

.user:first-child {
  padding-top: 0;
}

.user:last-child {
  padding-bottom: 0;
  border-bottom: none;
}

.user-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  min-width: 0;
}

.user-name {
  font-size: 0.95rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.user--off .user-name {
  color: var(--text-secondary);
}

.user-state {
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

.user-until {
  font-size: 0.78rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
}

.user-note,
.user-hint {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.45;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
  white-space: pre-line;
}

.user-hint {
  color: var(--text-muted);
}

.user-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
</style>
