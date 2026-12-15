<script setup lang="ts">
// One user in the list: their state, the last day of access, the quota, the note, one button for
// their configs and links (specs/35-simpler-flows.md: one, however many listeners are shared),
// what they have open now (the Connections page), and what can be done with them.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import ActionMenu, { type ActionMenuItem } from '../common/ActionMenu.vue'
import { detailsOf } from '../../composables/useHubUsers'
import { useMediaQuery } from '../../composables/useMediaQuery'
import { useSettingsStore } from '../../stores/settings'
import type { SharedListener, User, UserUsage } from '../../types/hub'
import { formatBytes } from '../../utils/format'
import UsageAmount from './UsageAmount.vue'
import UsageChart from './UsageChart.vue'
import QuotaMeter from './QuotaMeter.vue'
import { expiryDay } from './expiry'

export type UserAction = 'connections' | 'edit' | 'toggle' | 'restart' | 'rotate' | 'delete'

const props = defineProps<{
  user: User
  listeners: SharedListener[]
  /** The shared listeners that run. */
  running: ReadonlySet<number>
  busy: boolean
  /** What they moved in 30 days: null when nothing, absent when that isn't known. */
  usage?: UserUsage | null
  /** Whether users are being selected. */
  selecting: boolean
}>()
const selected = defineModel<boolean>('selected', { required: true })
const emit = defineEmits<{ action: [UserAction]; show: []; usage: [] }>()
const { t, locale } = useI18n()
const settings = useSettingsStore()

const usageNamed = computed(() => {
  const { name } = props.user
  if (!props.usage) return t('users.usage.namedNone', { name })
  const { upload, download } = props.usage.total
  return t('users.usage.named', { name, down: formatBytes(download, settings.byteUnits), up: formatBytes(upload, settings.byteUnits) })
})

const ends = computed(() => {
  const at = props.user.expires_at
  if (at === null) return ''
  const day = expiryDay(at, locale.value)
  return props.user.disabled === 'expired' ? t('users.ended', { day }) : t('users.until', { day })
})
const state = computed(() => t({ expired: 'users.expired', quota: 'users.overQuota', admin: 'users.disabled' }[props.user.disabled ?? 'admin']))
/** Their configs (WireGuard) and links: none to show without a private key, none that works while they or every listener is off. */
const access = computed(() => {
  const there = props.user.listeners.filter((l) => l.has_config)
  return there.length ? { off: !props.user.enabled || !there.some((l) => props.running.has(l.id)) } : null
})
/** Where they may connect, when that isn't everywhere. */
const narrowed = computed(() => {
  const access = props.user.access
  if (access === null) return ''
  const names = props.listeners.filter((l) => access.includes(l.id)).map((l) => l.name ?? `#${l.id}`)
  return names.length ? t('users.access.only', { listeners: names.join(', ') }) : t('users.access.none')
})
const noConfig = computed(() => props.user.listeners.filter((l) => !l.has_config))

/** A phone has no room for the link beside the buttons: it is in the menu there. */
const narrow = useMediaQuery('(max-width: 600px)')
const menu = computed<ActionMenuItem<UserAction>[]>(() => [
  ...(narrow.value && props.user.enabled ? [{ id: 'connections' as const, label: t('users.actions.connections'), test: 'action-connections' }] : []),
  ...(props.user.quota ? [{ id: 'restart' as const, label: t('users.actions.restart'), test: 'action-restart' }] : []),
  { id: 'toggle', label: detailsOf(props.user).enabled ? t('users.actions.disable') : t('users.actions.enable'), test: 'action-toggle' },
  { id: 'rotate', label: t('users.actions.rotate'), test: 'action-rotate' },
  { id: 'delete', label: t('users.actions.delete'), danger: true, test: 'action-delete' },
])
</script>

<template>
  <li class="user" :class="{ 'user--off': !user.enabled }" data-test="user-row">
    <div class="user-head">
      <label v-if="selecting" class="user-pick">
        <input v-model="selected" type="checkbox" data-test="user-select" />
        <span class="user-name">{{ user.name }}</span>
      </label>
      <span v-else class="user-name">{{ user.name }}</span>
      <span v-if="!user.enabled" class="user-state" data-test="user-state">
        <span class="off-shape" aria-hidden="true" />{{ state }}
      </span>
      <span v-if="ends" class="user-until" data-test="user-until">{{ ends }}</span>
    </div>
    <p v-if="user.note" class="user-note" data-test="user-note">{{ user.note }}</p>
    <p v-if="narrowed" class="user-hint" data-test="user-access">{{ narrowed }}</p>
    <QuotaMeter v-if="user.quota" :quota="user.quota" />
    <button v-if="usage !== undefined" type="button" class="user-usage" :aria-label="usageNamed" data-test="user-usage" @click="emit('usage')">
      <template v-if="usage">
        <UsageChart small :points="usage.points" />
        <UsageAmount :traffic="usage.total" />
        <span>{{ t('users.usage.period30') }}</span>
      </template>
      <span v-else>{{ t('users.usage.none') }}</span>
    </button>
    <p v-if="noConfig.length" class="user-hint">{{ t('users.noConfig') }}</p>
    <div v-if="!selecting" class="user-actions" role="group" :aria-label="t('users.actions.label', { name: user.name })">
      <button
        v-if="access"
        type="button"
        class="ui-btn ui-btn--small ui-btn--tinted"
        :disabled="busy || access.off"
        :aria-label="t('users.actions.accessNamed', { name: user.name })"
        data-test="user-show"
        @click="emit('show')"
      >
        {{ t('users.actions.access') }}
      </button>
      <button type="button" class="ui-btn ui-btn--small" :disabled="busy" :aria-label="t('users.actions.editNamed', { name: user.name })" data-test="user-edit" @click="emit('action', 'edit')">
        {{ t('users.actions.edit') }}
      </button>
      <RouterLink
        v-if="user.enabled && !narrow"
        class="ui-btn ui-btn--small ui-btn--ghost"
        :to="{ name: 'connections', query: { user: user.id } }"
        :aria-label="t('users.actions.connectionsNamed', { name: user.name })"
        data-test="user-connections"
      >
        {{ t('users.actions.connections') }}
      </RouterLink>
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

.user-pick {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  min-height: 32px;
  cursor: pointer;
}

.user-pick input {
  flex: none;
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

.user-usage {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  align-self: flex-start;
  gap: 4px 12px;
  min-height: 32px;
  max-width: 100%;
  margin: 0 -8px;
  padding: 2px 8px;
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-muted);
  font-family: inherit;
  font-size: 0.76rem;
  text-align: left;
  cursor: pointer;
}

.user-usage:hover {
  background: var(--bg-hover);
  color: var(--text-secondary);
}

.user-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

@media (max-width: 768px), (pointer: coarse) {
  .user-pick,
  .user-usage {
    min-height: 44px;
  }
}
</style>
