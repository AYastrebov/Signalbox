<script setup lang="ts">
// One user in the list: who they are (their state, the last day of access, the note), what they
// moved and how much of their quota that is, and what can be done with them: one button for their
// configs and links (specs/35-simpler-flows.md: one, however many listeners are shared), Edit,
// what they have open now (the Connections page) and the rest. Side by side in a wide list, under
// one another on a phone; the list is the container the layout asks about (UsersView `.users`).
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import ActionMenu, { type ActionMenuItem } from '../common/ActionMenu.vue'
import { detailsOf } from '../../composables/useHubUsers'
import { useMediaQuery } from '../../composables/useMediaQuery'
import { useNow } from '../../composables/useNow'
import { useSettingsStore } from '../../stores/settings'
import type { SharedListener, User, UserUsage } from '../../types/hub'
import { formatBytes } from '../../utils/format'
import UsageAmount from './UsageAmount.vue'
import UsageChart from './UsageChart.vue'
import QuotaMeter from './QuotaMeter.vue'
import { daysLeft, ENDING_DAYS, expiryDay } from './expiry'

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

const now = useNow(60_000)
/** Days of access left, in its last week: then the row says so, marked. */
const ending = computed(() => {
  const at = props.user.expires_at
  if (at === null || props.user.disabled === 'expired') return null
  const left = Math.max(0, daysLeft(at, now.value))
  return left <= ENDING_DAYS ? left : null
})
const ends = computed(() => {
  const at = props.user.expires_at
  if (at === null) return ''
  const day = expiryDay(at, locale.value)
  if (props.user.disabled === 'expired') return t('users.ended', { day })
  if (ending.value === null) return t('users.until', { day })
  return ending.value ? t('users.ending', { day, n: ending.value }, ending.value) : t('users.endsToday')
})
const state = computed(() => t({ expired: 'users.expired', quota: 'users.overQuota', admin: 'users.disabled' }[props.user.disabled ?? 'admin']))
/** Their configs (WireGuard) and links: none to show without a private key. `off` says why none works now, while they or every listener is off. */
const access = computed(() => {
  const there = props.user.listeners.filter((l) => l.has_config)
  if (!there.length) return null
  const { disabled, quota, enabled } = props.user
  const off = !enabled
    ? disabled === 'expired'
      ? t('users.noAccess.expired')
      : disabled !== 'quota'
        ? t('users.noAccess.disabled')
        : quota?.resets_at
          ? t('users.noAccess.quotaUntil')
          : t('users.noAccess.quota')
    : there.some((l) => props.running.has(l.id))
      ? ''
      : t('users.noAccess.listeners')
  return { off }
})
const whyId = `${useId()}-why`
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
    <div class="user-who">
      <div class="user-head">
        <label v-if="selecting" class="user-pick">
          <input v-model="selected" type="checkbox" data-test="user-select" />
          <span class="user-name">{{ user.name }}</span>
        </label>
        <span v-else class="user-name">{{ user.name }}</span>
        <span v-if="!user.enabled" class="user-state" data-test="user-state">
          <span class="off-shape" aria-hidden="true" />{{ state }}
        </span>
        <span v-if="ends" class="user-until" :class="{ 'user-until--soon': ending !== null }" data-test="user-until"><span v-if="ending !== null" class="soon-shape" aria-hidden="true" />{{ ends }}</span>
      </div>
      <p v-if="user.note" class="user-note" data-test="user-note">{{ user.note }}</p>
      <p v-if="narrowed" class="user-hint" data-test="user-access">{{ narrowed }}</p>
      <p v-if="noConfig.length" class="user-hint">{{ t('users.noConfig') }}</p>
      <p v-if="access?.off && !selecting" :id="whyId" class="user-hint" data-test="user-no-access">{{ access.off }}</p>
    </div>
    <div v-if="user.quota || usage !== undefined" class="user-traffic">
      <button v-if="usage !== undefined" type="button" class="user-usage" :aria-label="usageNamed" data-test="user-usage" @click="emit('usage')">
        <template v-if="usage">
          <UsageChart small :points="usage.points" />
          <UsageAmount :traffic="usage.total" />
          <span>{{ t('users.usage.period30') }}</span>
        </template>
        <span v-else>{{ t('users.usage.none') }}</span>
      </button>
      <QuotaMeter v-if="user.quota" :quota="user.quota" />
    </div>
    <div v-if="!selecting" class="user-actions" role="group" :aria-label="t('users.actions.label', { name: user.name })">
      <!-- Greyed, it still takes focus, so its reason is heard as well as seen. -->
      <button
        v-if="access"
        type="button"
        class="ui-btn ui-btn--small ui-btn--tinted"
        :disabled="busy"
        :aria-disabled="access.off ? 'true' : undefined"
        :aria-describedby="access.off ? whyId : undefined"
        :aria-label="t('users.actions.accessNamed', { name: user.name })"
        data-test="user-show"
        @click="access.off || emit('show')"
      >
        {{ t('users.actions.access') }}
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
      <button type="button" class="ui-btn ui-btn--small" :disabled="busy" :aria-label="t('users.actions.editNamed', { name: user.name })" data-test="user-edit" @click="emit('action', 'edit')">
        {{ t('users.actions.edit') }}
      </button>
      <ActionMenu :name="user.name" :items="menu" :disabled="busy" @select="emit('action', $event)" />
    </div>
  </li>
</template>

<style scoped>
.user {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px 20px;
  min-width: 0;
  padding: 14px 0;
  border-bottom: 1px solid var(--border);
}

.user-who {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.user-traffic {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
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

/* Ending soon: a shape and other words as well as the colour. */
.user-until--soon {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--warning);
}

.soon-shape {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 1px;
  background: currentColor;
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
  max-width: calc(100% + 16px);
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

/* The buttons beside the rest, at the same edge in every row. */
@container users (min-width: 34rem) {
  .user {
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    padding: 12px 0;
  }

  .user-who,
  .user-traffic {
    grid-column: 1;
  }

  .user-actions {
    grid-column: 2;
    grid-row: 1 / span 2;
    justify-content: flex-end;
  }
}

/* Who, what they moved, what to do: one line. */
@container users (min-width: 56rem) {
  .user {
    /* The buttons' widths differ, and what they moved still starts at one line in every row. */
    grid-template-columns: 26% minmax(0, 1fr) auto;
    align-items: center;
  }

  .user-traffic {
    grid-column: 2;
  }

  .user-actions {
    grid-column: 3;
    grid-row: 1;
  }
}

@media (max-width: 768px), (pointer: coarse) {
  .user-pick,
  .user-usage {
    min-height: 44px;
  }

  /* The target is 44 px high and the line it's on isn't. */
  .user-usage {
    margin-block: -6px;
  }
}
</style>
