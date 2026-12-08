<script setup lang="ts">
// Shares a WireGuard listener with users, or stops (specs/31-users.md). Its clients can become
// users and keep the configs they have. Applied at once: there is no text to review, only a mark
// on the listener.
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useModal } from '../../composables/useModal'
import { peerKeys } from '../../forms/wireguard-clients'
import type { Sharing } from '../../types/hub'
import type { ListenerItem } from './ListenerRow.vue'

const props = defineProps<{
  open: boolean
  item: ListenerItem | null
  /** Sharing can set the reload grace: nobody did. */
  offerGrace: boolean
  /** Says what went wrong, or null. */
  apply: (item: ListenerItem, sharing: Sharing) => Promise<string | null>
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()

const dialog = shallowRef<HTMLDialogElement | null>(null)
const heading = shallowRef<HTMLElement | null>(null)
const convert = shallowRef(false)
const grace = shallowRef(true)
const stopping = shallowRef(false)
const busy = shallowRef(false)
const error = shallowRef<string | null>(null)

const name = computed(() => props.item?.label ?? '')
const users = computed(() => props.item?.row.users)
const clients = computed(() => peerKeys(props.item?.row.entry ?? null))

useModal(
  () => dialog.value,
  () => props.open,
  {
    reset() {
      convert.value = false
      grace.value = true
      stopping.value = false
      error.value = null
    },
    opened: () => heading.value?.focus(),
  },
)

async function run(sharing: Sharing) {
  const item = props.item
  if (!item || busy.value) return
  busy.value = true
  error.value = null
  const refused = await props.apply(item, sharing)
  busy.value = false
  if (props.item?.key !== item.key) return
  if (refused === null) emit('close')
  else error.value = refused
}
const share = () => run({ shared: true, clients: convert.value ? clients.value : [], reload_grace: props.offerGrace && grace.value })
const convertAll = () => run({ shared: true, clients: clients.value })
const stop = () => run({ shared: false })
</script>

<template>
  <dialog ref="dialog" class="lu-dialog" aria-labelledby="listener-users-title" @cancel.prevent="emit('close')" @close="open && emit('close')">
    <div v-if="open" class="lu">
      <h2 id="listener-users-title" ref="heading" class="lu-title" tabindex="-1">{{ users === undefined ? t('listeners.users.shareTitle', { name }) : t('listeners.users.title', { name }) }}</h2>

      <form v-if="users === undefined" class="lu-part" @submit.prevent="share">
        <p class="lu-text">{{ t('listeners.users.about') }}</p>
        <label v-if="clients.length" class="lu-check">
          <input v-model="convert" type="checkbox" data-test="lu-convert" />
          <span>
            {{ t('listeners.users.convert', { n: clients.length }, clients.length) }}
            <small class="lu-help">{{ t('listeners.users.convertHelp') }}</small>
          </span>
        </label>
        <label v-if="offerGrace" class="lu-check">
          <input v-model="grace" type="checkbox" data-test="lu-grace" />
          <span>
            {{ t('listeners.users.grace') }}
            <small class="lu-help">{{ t('listeners.users.graceHelp') }}</small>
          </span>
        </label>
        <p v-if="error" class="lu-error" role="alert" data-test="lu-error">{{ error }}</p>
        <div class="lu-actions">
          <button type="button" class="ui-btn" @click="emit('close')">{{ t('listeners.users.cancel') }}</button>
          <button type="submit" class="ui-btn ui-btn--tinted" :aria-disabled="busy" data-test="lu-share">{{ busy ? t('listeners.users.applying') : t('listeners.users.share') }}</button>
        </div>
      </form>

      <div v-else class="lu-part">
        <p class="lu-text">{{ users ? t('listeners.users.has', { n: users }, users) : t('listeners.users.hasNone') }}</p>
        <p><RouterLink class="ui-btn ui-btn--tinted" :to="{ name: 'users' }">{{ t('listeners.users.open') }}</RouterLink></p>
        <div v-if="clients.length" class="lu-more">
          <p class="lu-text">{{ t('listeners.users.ownClients', { n: clients.length }, clients.length) }}</p>
          <button type="button" class="ui-btn ui-btn--small" :aria-disabled="busy" data-test="lu-convert-all" @click="convertAll">{{ t('listeners.users.convertAll', clients.length) }}</button>
        </div>
        <div class="lu-more">
          <p class="lu-text">{{ clients.length ? t('listeners.users.stopText') : t('listeners.users.stopNoClients') }}</p>
          <!-- One button, so asking again keeps its focus. -->
          <button v-if="clients.length" type="button" class="ui-btn ui-btn--small" :class="stopping ? 'ui-btn--destructive' : 'ui-btn--danger'" :aria-disabled="busy" data-test="lu-stop" @click="stopping ? stop() : (stopping = true)">
            {{ stopping ? t('listeners.users.stopConfirm') : t('listeners.users.stop') }}
          </button>
        </div>
        <p v-if="error" class="lu-error" role="alert" data-test="lu-error">{{ error }}</p>
        <div class="lu-actions">
          <button type="button" class="ui-btn" data-test="lu-close" @click="emit('close')">{{ t('listeners.users.close') }}</button>
        </div>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.lu-dialog {
  --btn-bg: var(--bg-elevated);
  margin: auto;
  width: min(92vw, 32rem);
  max-height: 90vh;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-card);
}

.lu-dialog::backdrop {
  background: var(--scrim);
  backdrop-filter: blur(2px);
}

.lu {
  padding: 24px;
}

.lu,
.lu-part {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.lu-title {
  font-size: 1.05rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.lu-text {
  margin: 0;
  font-size: 0.85rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.lu-check {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  font-size: 0.85rem;
  line-height: 1.45;
  cursor: pointer;
}

.lu-check input {
  flex: none;
  margin-top: 3px;
}

.lu-help {
  display: block;
  margin-top: 2px;
  font-size: 0.78rem;
  color: var(--text-muted);
}

.lu-more {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
}

.lu-error {
  margin: 0;
  font-size: 0.82rem;
  color: var(--danger);
  overflow-wrap: anywhere;
}

.lu-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 480px) {
  .lu {
    padding: 16px;
  }
}

@media (max-width: 768px), (pointer: coarse) {
  .lu-check {
    min-height: 44px;
  }
}
</style>
