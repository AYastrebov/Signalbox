<script setup lang="ts">
// Adds or changes a user (specs/31-users.md): the name, the last day of access, the quota, the
// listeners they may use and a note. A later day, or none, lets someone whose time was up back in;
// so does a higher quota, or none, with someone whose quota is used up.
import { computed, shallowRef, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { detailsOf, type UserDetails } from '../../composables/useHubUsers'
import { useModal } from '../../composables/useModal'
import { useSettingsStore } from '../../stores/settings'
import type { SharedListener, User } from '../../types/hub'
import QuotaInput from './QuotaInput.vue'
import { fromDateInput, toDateInput } from './expiry'
import { fromQuotaInput, toQuotaInput } from './quota'

const props = defineProps<{
  open: boolean
  /** The user to change; null to add one. */
  user: User | null
  /** The listeners shared with users. */
  listeners: SharedListener[]
  /** Whether the hub has quotas. */
  limits: boolean
  /** Throws what the hub refuses. */
  save: (details: UserDetails) => Promise<void>
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const settings = useSettingsStore()

const dialog = shallowRef<HTMLDialogElement | null>(null)
const nameInput = shallowRef<HTMLInputElement | null>(null)
const uid = useId()

const name = shallowRef('')
const until = shallowRef('')
const size = shallowRef('')
const reset = shallowRef<'never' | 'daily' | 'weekly' | 'monthly'>('never')
const note = shallowRef('')
/** Every shared listener, later ones too; or only the chosen ones. */
const everywhere = shallowRef(true)
const chosen = shallowRef<number[]>([])
const saving = shallowRef(false)
const error = shallowRef<string | null>(null)
/** The user as the dialog opened: the list keeps loading under it. */
const opened = shallowRef<User | null>(null)

/** With one listener there is nothing to choose, unless something was. */
const choosable = computed(() => props.listeners.length > 1 || (opened.value?.access ?? null) !== null)
const expired = computed(() => opened.value?.disabled === 'expired')
const over = computed(() => opened.value?.disabled === 'quota')

useModal(
  () => dialog.value,
  () => props.open,
  {
    reset() {
      opened.value = props.user
      name.value = props.user?.name ?? ''
      until.value = toDateInput(props.user?.expires_at ?? null)
      size.value = toQuotaInput(props.user?.quota?.bytes, settings.byteUnits)
      reset.value = props.user ? (props.user.quota?.reset ?? 'never') : 'monthly'
      note.value = props.user?.note ?? ''
      everywhere.value = (props.user?.access ?? null) === null
      chosen.value = props.user?.access ?? props.listeners.map((l) => l.id)
      error.value = null
    },
    opened: () => nameInput.value?.focus(),
  },
)

async function submit() {
  if (saving.value) return
  const user = opened.value
  const was = user ? detailsOf(user) : { name: '', note: '', enabled: true, expires_at: null, access: null, quota: null }
  // A date that wasn't touched keeps the moment it stands for.
  const expires_at = until.value === toDateInput(was.expires_at) ? was.expires_at : fromDateInput(until.value)
  const extended = expired.value && (expires_at === null || expires_at * 1000 > Date.now())
  // So does a size, which may be rounded.
  const bytes = size.value === toQuotaInput(was.quota?.bytes, settings.byteUnits) ? (was.quota?.bytes ?? null) : fromQuotaInput(size.value, settings.byteUnits)
  const quota = bytes === null ? null : { bytes, reset: reset.value === 'never' ? null : reset.value }
  // A listener that isn't shared any more can't be chosen.
  const access = everywhere.value ? null : chosen.value.filter((id) => props.listeners.some((l) => l.id === id))
  saving.value = true
  error.value = null
  try {
    await props.save({ name: name.value.trim(), note: note.value.trim(), enabled: was.enabled || extended, expires_at, access, quota })
    emit('close')
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <dialog ref="dialog" class="user-dialog" :aria-labelledby="`${uid}-title`" @cancel.prevent="emit('close')" @close="open && emit('close')">
    <form v-if="open" class="user-form" @submit.prevent="submit">
      <h2 :id="`${uid}-title`" class="user-title">{{ opened ? t('users.dialog.edit', { name: opened.name }) : t('users.dialog.add') }}</h2>

      <label class="user-field">
        <span class="user-label">{{ t('users.dialog.name') }}</span>
        <input
          ref="nameInput"
          v-model="name"
          class="user-input"
          type="text"
          maxlength="64"
          required
          autocomplete="off"
          :aria-invalid="!!error"
          :aria-describedby="error ? `${uid}-error` : undefined"
          data-test="user-name"
        />
      </label>
      <div class="user-field">
        <label class="user-label" :for="`${uid}-until`">{{ t('users.dialog.until') }}</label>
        <input :id="`${uid}-until`" v-model="until" class="user-input user-input--date" type="date" :aria-describedby="`${uid}-until-help`" data-test="user-until" />
        <small :id="`${uid}-until-help`" class="user-help">{{ expired ? t('users.dialog.untilExpired') : t('users.dialog.untilHelp') }}</small>
      </div>
      <div v-if="limits" class="user-field">
        <label class="user-label" :for="`${uid}-quota`">{{ t('users.quota.label') }}</label>
        <div class="user-quota">
          <QuotaInput :id="`${uid}-quota`" v-model="size" :describedby="`${uid}-quota-help`" />
          <select v-if="size !== ''" v-model="reset" class="user-input user-reset" :aria-label="t('users.quota.reset')" data-test="user-reset">
            <option v-for="r in ['never', 'daily', 'weekly', 'monthly']" :key="r" :value="r">{{ t(`users.quota.${r}`) }}</option>
          </select>
        </div>
        <small :id="`${uid}-quota-help`" class="user-help">
          {{ over ? t('users.quota.helpOver') : t('users.quota.help') }} <template v-if="size !== '' && reset !== 'never'">{{ t('users.quota.utc') }}</template>
        </small>
      </div>
      <fieldset v-if="choosable" class="user-field user-access">
        <legend class="user-label">{{ t('users.access.label') }}</legend>
        <label class="user-check">
          <input v-model="everywhere" type="radio" :name="`${uid}-access`" :value="true" data-test="user-everywhere" />
          <span>{{ t('users.access.all') }}</span>
        </label>
        <label class="user-check">
          <input v-model="everywhere" type="radio" :name="`${uid}-access`" :value="false" data-test="user-narrowed" />
          <span>{{ t('users.access.chosen') }}</span>
        </label>
        <ul v-if="!everywhere" class="user-listeners" :aria-label="t('users.access.label')">
          <li v-for="l in listeners" :key="l.id">
            <label class="user-check">
              <input v-model="chosen" type="checkbox" :value="l.id" data-test="user-listener" />
              <span class="user-listener">{{ l.name ?? `#${l.id}` }}</span>
            </label>
          </li>
        </ul>
        <small v-if="!everywhere && !chosen.length" class="user-help">{{ t('users.access.noneHelp') }}</small>
      </fieldset>
      <label class="user-field">
        <span class="user-label">{{ t('users.dialog.note') }}</span>
        <textarea v-model="note" class="user-input" rows="2" maxlength="1000" data-test="user-note" />
      </label>

      <p v-if="error" :id="`${uid}-error`" class="user-error" role="alert" data-test="user-error">{{ error }}</p>
      <div class="user-actions">
        <button type="button" class="ui-btn" data-test="user-cancel" @click="emit('close')">{{ t('users.dialog.cancel') }}</button>
        <button type="submit" class="ui-btn ui-btn--tinted" :aria-disabled="saving" data-test="user-save">{{ opened ? t('users.dialog.save') : t('users.add') }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.user-dialog {
  --btn-bg: var(--bg-elevated);
  margin: auto;
  width: min(92vw, 28rem);
  max-height: 90vh;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-card);
}

.user-dialog::backdrop {
  background: var(--scrim);
  backdrop-filter: blur(2px);
}

.user-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 24px;
}

.user-title {
  font-size: 1.05rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.user-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.user-label {
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.user-input {
  width: 100%;
  min-height: 44px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 0.9rem;
}

.user-input--date {
  width: auto;
  align-self: flex-start;
  font-family: var(--font-mono);
  color-scheme: inherit;
}

.user-quota {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.user-reset {
  flex: 1 1 10rem;
  width: auto;
  min-width: 0;
}

textarea.user-input {
  resize: vertical;
}

.user-access {
  margin: 0;
  padding: 0;
  border: none;
  min-width: 0;
}

.user-access legend {
  padding: 0;
  margin-bottom: 6px;
}

.user-check {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 32px;
  font-size: 0.85rem;
  cursor: pointer;
}

.user-check input {
  flex: none;
}

.user-listeners {
  margin: 0;
  padding: 0 0 0 23px;
  list-style: none;
}

.user-listener {
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
  min-width: 0;
}

.user-help {
  font-size: 0.76rem;
  line-height: 1.45;
  color: var(--text-muted);
}

.user-error {
  margin: 0;
  font-size: 0.82rem;
  color: var(--danger);
}

.user-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 768px), (pointer: coarse) {
  .user-check {
    min-height: 44px;
  }
}

@media (max-width: 480px) {
  .user-form {
    padding: 16px;
  }

  /* Smaller text zooms the page in iOS when the field gets focus. */
  .user-input {
    font-size: 16px;
  }
}
</style>
