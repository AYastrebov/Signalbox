<script setup lang="ts">
// Shares a listener with users, or stops (specs/31-users.md). A WireGuard listener's clients can
// become users and keep the configs they have; of any other, each user has a copy on one of the
// ports given here, or a path of its WebSocket. Applied at once: there is no text to review, only a mark on the listener.
// To share, it says what happens and what stops, and keeps the choices with defaults under More
// options (specs/35-simpler-flows.md): a port range the hub can't take opens them.
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useModal } from '../../composables/useModal'
import { freeUserPorts, hasPaths, isQuic, readPorts, sharedBy, takesPaths } from '../../forms/user-sharing'
import { peerKeys } from '../../forms/wireguard-clients'
import type { SharingItem } from '../../composables/useListenerSharing'
import type { Sharing } from '../../types/hub'
import MoreOptions from '../forms/MoreOptions.vue'
import UserPortsFields from './UserPortsFields.vue'

const props = defineProps<{
  open: boolean
  item: SharingItem | null
  /** Sharing can set the reload grace: nobody did. */
  offerGrace: boolean
  /** The hub can give each user a path (`user-paths`). */
  offerPaths: boolean
  /** The ports every other listener holds. */
  usedPorts: Array<[number, number]>
  /** Says what went wrong, or null. */
  apply: (item: SharingItem, sharing: Sharing) => Promise<string | null>
  /** Opened on the Users page: no link to it. */
  here?: boolean
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()

const dialog = shallowRef<HTMLDialogElement | null>(null)
const heading = shallowRef<HTMLElement | null>(null)
const convert = shallowRef(false)
const grace = shallowRef(true)
const first = shallowRef<string | number>('')
const last = shallowRef<string | number>('')
const stopping = shallowRef(false)
const more = shallowRef(false)
const busy = shallowRef(false)
const error = shallowRef<string | null>(null)

const name = computed(() => props.item?.label ?? '')
const users = computed(() => props.item?.row.users)
const entry = computed(() => props.item?.row.entry ?? null)
const clients = computed(() => peerKeys(entry.value))
/** Users have links to it, not configs. */
const links = computed(() => sharedBy(entry.value) === 'copies')
const canPath = computed(() => props.offerPaths && takesPaths(entry.value))
const way = shallowRef<'path' | 'port'>('path')
/** Users have, or will have, a path of it each. */
const paths = computed(() => (users.value === undefined ? canPath.value && way.value === 'path' : !!props.item && hasPaths(props.item.row)))
/** Users have, or will have, copies of it on ports of their own. */
const copies = computed(() => links.value && !paths.value)
const quic = computed(() => isQuic(entry.value))
const ports = computed(() => readPorts(first.value, last.value))
const samePorts = computed(() => {
  const was = props.item?.row.user_ports
  return !!was && was.first === ports.value?.first && was.last === ports.value.last
})

useModal(
  () => dialog.value,
  () => props.open,
  {
    reset() {
      convert.value = false
      grace.value = true
      way.value = 'path'
      const range = props.item?.row.user_ports ?? freeUserPorts(props.usedPorts)
      first.value = range.first
      last.value = range.last
      stopping.value = false
      more.value = false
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
  else {
    error.value = refused
    // What the hub refuses is most often the ports, which are under More options.
    if (users.value === undefined && copies.value) more.value = true
  }
}
/** A range that can't be sent is never hidden. */
watch(
  () => props.open && users.value === undefined && copies.value && !ports.value,
  (bad) => {
    if (bad) more.value = true
  },
)
/** Whether there is anything to choose. */
const hasMore = computed(() => canPath.value || copies.value || clients.value.length > 0 || props.offerGrace)
const share = () => {
  const reload_grace = props.offerGrace && grace.value
  if (paths.value) return run({ shared: true, reload_grace })
  if (!copies.value) return run({ shared: true, clients: convert.value ? clients.value : [], reload_grace })
  if (ports.value) return run({ shared: true, ports: ports.value, reload_grace })
}
const changePorts = () => {
  if (ports.value && !samePorts.value) return run({ shared: true, ports: ports.value })
}
const convertAll = () => run({ shared: true, clients: clients.value })
const stop = () => run({ shared: false })
</script>

<template>
  <dialog ref="dialog" class="lu-dialog" aria-labelledby="listener-users-title" @cancel.prevent="emit('close')" @close="open && emit('close')">
    <div v-if="open" class="lu">
      <h2 id="listener-users-title" ref="heading" class="lu-title" tabindex="-1">{{ users === undefined ? t('listeners.users.shareTitle', { name }) : t('listeners.users.title', { name }) }}</h2>

      <form v-if="users === undefined" class="lu-part" @submit.prevent="share">
        <p class="lu-text" data-test="lu-about">{{ links ? t('listeners.users.aboutLinks') : t('listeners.users.about') }}</p>
        <p v-if="links" class="lu-warn" data-test="lu-own">{{ t('listeners.users.ownStops') }}</p>
        <p v-if="copies && ports" class="lu-text" data-test="lu-ports-line">{{ t('listeners.users.portsLine', { first: ports.first, last: ports.last, protocol: quic ? 'UDP' : 'TCP' }) }}</p>
        <MoreOptions v-if="hasMore" v-model:open="more" :label="t('listeners.users.more')" data-test="lu-more">
          <div class="lu-part">
            <fieldset v-if="canPath" class="lu-ways">
              <legend class="lu-legend">{{ t('listeners.users.way') }}</legend>
              <label v-for="w in (['path', 'port'] as const)" :key="w" class="lu-check">
                <input v-model="way" type="radio" name="lu-way" :value="w" :data-test="`lu-way-${w}`" />
                <span>
                  {{ t(`listeners.users.ways.${w}`) }}
                  <small class="lu-help">{{ t(`listeners.users.ways.${w}Help`) }}</small>
                </span>
              </label>
            </fieldset>
            <template v-if="copies">
              <UserPortsFields v-model:first="first" v-model:last="last" :udp="quic" />
              <p v-if="quic" class="lu-text" data-test="lu-quic">{{ t('listeners.users.quic') }}</p>
            </template>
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
          </div>
        </MoreOptions>
        <p v-if="error" class="lu-error" role="alert" data-test="lu-error">{{ error }}</p>
        <div class="lu-actions">
          <button type="button" class="ui-btn" @click="emit('close')">{{ t('listeners.users.cancel') }}</button>
          <button type="submit" class="ui-btn ui-btn--tinted" :aria-disabled="busy || (copies && !ports)" data-test="lu-share">{{ busy ? t('listeners.users.applying') : t('listeners.users.share') }}</button>
        </div>
      </form>

      <div v-else class="lu-part">
        <p class="lu-text">{{ users ? t('listeners.users.has', { n: users }, users) : t('listeners.users.hasNone') }}</p>
        <p v-if="paths" class="lu-text" data-test="lu-paths">{{ t('listeners.users.hasPaths') }}</p>
        <p v-if="!here"><RouterLink class="ui-btn ui-btn--tinted" :to="{ name: 'users' }">{{ t('listeners.users.open') }}</RouterLink></p>
        <div v-if="clients.length" class="lu-more">
          <p class="lu-text">{{ t('listeners.users.ownClients', { n: clients.length }, clients.length) }}</p>
          <button type="button" class="ui-btn ui-btn--small" :aria-disabled="busy" data-test="lu-convert-all" @click="convertAll">{{ t('listeners.users.convertAll', clients.length) }}</button>
        </div>
        <form v-if="copies" class="lu-more" @submit.prevent="changePorts">
          <UserPortsFields v-model:first="first" v-model:last="last" :udp="quic" />
          <p v-if="!samePorts" class="lu-warn">{{ t('listeners.users.portsMove') }}</p>
          <button type="submit" class="ui-btn ui-btn--small" :aria-disabled="busy || !ports || samePorts" data-test="lu-ports">{{ t('listeners.users.portsSave') }}</button>
        </form>
        <div class="lu-more">
          <p class="lu-text">{{ copies ? t('listeners.users.stopCopies') : paths ? t('listeners.users.stopPaths') : clients.length ? t('listeners.users.stopText') : t('listeners.users.stopNoClients') }}</p>
          <!-- One button, so asking again keeps its focus. -->
          <button v-if="links || clients.length" type="button" class="ui-btn ui-btn--small" :class="stopping ? 'ui-btn--destructive' : 'ui-btn--danger'" :aria-disabled="busy" data-test="lu-stop" @click="stopping ? stop() : (stopping = true)">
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

.lu-warn {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--warning);
  border-radius: var(--radius-sm);
  font-size: 0.82rem;
  line-height: 1.5;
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

.lu-ways {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  border: none;
  min-width: 0;
}

.lu-legend {
  margin-bottom: 8px;
  padding: 0;
  font-size: 0.8rem;
  color: var(--text-secondary);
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
