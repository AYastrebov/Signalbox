<script setup lang="ts">
// Adding an exit (specs/27-protocol-forms.md, "Stage 3", "Adding an exit"): one server, a
// round-robin group of one inline client named after the exit; that server from a WireGuard
// client's own file (spec 32, stage 4); or a group of existing exits
// (and `direct`) of a chosen type, each its own `{chain: [m]}` alternative (shoes 0.3.7,
// spec 28). It builds the entry and hands it to the page, whose form does the rest.
import { computed, nextTick, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { freeName } from '../../forms/presets'
import { wrapHop } from '../../forms/group-members'
import { CLIENT_PROTOCOLS, groupPrefill } from '../../forms/registry'
import { importClient, nameFromFile, type ConfFile, type Message } from '../../forms/wireguard-conf'
import ConfImport, { confProblem } from '../forms/ConfImport.vue'
import { oneServerExit } from './exit-info'

const props = defineProps<{
  open: boolean
  /** Every client group name, from every source. */
  groups: string[]
  /** Control names in use, for a free default name. */
  existingNames: string[]
}>()
const emit = defineEmits<{ create: [entry: Record<string, unknown>, notes?: Message[]]; close: [] }>()
const { t } = useI18n()

/** The group types in the order the spec lists them, with their label keys (shoes 0.3.7 has no fallback). */
const TYPES = [
  { type: 'selector', key: 'exits.type.selector' },
  { type: 'url-test', key: 'exits.type.urlTest' },
  { type: 'round-robin', key: 'exits.type.roundRobin' },
] as const

const name = shallowRef('')
const start = shallowRef<'one' | 'import' | 'group'>('one')
/** The file to import. It holds a private key: gone once the dialog closes. */
const files = shallowRef<ConfFile[]>([])
const error = shallowRef<string | null>(null)
const protocol = shallowRef('vless')
const type = shallowRef<string>('selector')
const members = shallowRef<string[]>([])
const dialog = shallowRef<HTMLDialogElement | null>(null)
const heading = shallowRef<HTMLElement | null>(null)

/** A free name, after the file once there is one. */
const suggested = computed(() => freeName(nameFromFile(files.value[0]?.name ?? '') || 'exit', props.existingNames))
watch(suggested, (now, before) => {
  if (name.value === before) name.value = now
})

watch(
  () => props.open,
  async (open) => {
    const el = dialog.value
    if (!el) return
    files.value = []
    error.value = null
    if (open) {
      name.value = suggested.value
      members.value = []
      if (!el.open) {
        if (typeof el.showModal === 'function') el.showModal()
        else el.setAttribute('open', '')
      }
      await nextTick()
      heading.value?.focus()
    } else if (el.open) {
      if (typeof el.close === 'function') el.close()
      else el.removeAttribute('open')
    }
  },
  { flush: 'post' },
)

// The last problem was with another file.
watch(files, () => (error.value = null))

const choices = () => [...props.groups.filter((g) => g !== 'direct'), 'direct']

function next() {
  const exit = name.value.trim()
  if (!exit) return
  error.value = null
  if (start.value === 'one') {
    // `direct` connects itself: no address (client.rs:347-354).
    const client = protocol.value === 'direct' ? { protocol: { type: 'direct' } } : { address: '', protocol: { type: protocol.value } }
    emit('create', oneServerExit(exit, client))
    return
  }
  if (start.value === 'import') {
    try {
      const { client, notes } = importClient(files.value[0])
      emit('create', oneServerExit(exit, client), notes.map((n) => ({ ...n, key: `forms.import.note.${n.key}` })))
    } catch (e) {
      error.value = confProblem(t, e)
    }
    return
  }
  const picked = choices().filter((g) => members.value.includes(g))
  emit('create', {
    client_group: exit,
    // Round robin is shoes' default type: no key for it.
    ...(type.value === 'round-robin' ? {} : { type: type.value }),
    client_chains: picked.map(wrapHop),
    ...groupPrefill(type.value),
  })
}

function onCancel(e: Event) {
  e.preventDefault()
  emit('close')
}
</script>

<template>
  <dialog ref="dialog" class="add-dialog" aria-labelledby="add-exit-title" @cancel="onCancel" @close="open && emit('close')">
    <form v-if="open" class="add-exit" @submit.prevent="next">
      <h2 id="add-exit-title" ref="heading" class="add-title" tabindex="-1">{{ t('exits.addDialog.title') }}</h2>

      <div class="add-field">
        <label class="add-label" for="add-exit-name">{{ t('exits.addDialog.name') }}</label>
        <input id="add-exit-name" v-model="name" class="add-input" type="text" autocomplete="off" spellcheck="false" data-test="add-name" />
      </div>

      <fieldset class="add-group">
        <legend class="add-legend">{{ t('exits.addDialog.start') }}</legend>
        <label class="add-option">
          <input v-model="start" class="add-radio" type="radio" name="add-exit-start" value="one" data-test="start-one" />
          <span>{{ t('exits.addDialog.one') }}</span>
        </label>
        <p class="add-hint">{{ t('exits.addDialog.oneHint') }}</p>
        <label class="add-option">
          <input v-model="start" class="add-radio" type="radio" name="add-exit-start" value="import" data-test="start-import" />
          <span>{{ t('exits.addDialog.import') }}</span>
        </label>
        <p class="add-hint">{{ t('exits.addDialog.importHint') }}</p>
        <label class="add-option">
          <input v-model="start" class="add-radio" type="radio" name="add-exit-start" value="group" data-test="start-group" />
          <span>{{ t('exits.addDialog.group') }}</span>
        </label>
        <p class="add-hint">{{ t('exits.addDialog.groupHint') }}</p>
      </fieldset>

      <div v-if="start === 'one'" class="add-field">
        <label class="add-label" for="add-exit-protocol">{{ t('exits.addDialog.protocol') }}</label>
        <select id="add-exit-protocol" v-model="protocol" class="add-input" data-test="add-protocol">
          <option v-for="p in CLIENT_PROTOCOLS" :key="p.type" :value="p.type">{{ t(p.clientTitleKey ?? p.titleKey) }}</option>
        </select>
      </div>

      <ConfImport v-else-if="start === 'import'" v-model="files" :problem="error" />

      <template v-else>
        <fieldset class="add-group">
          <legend class="add-legend">{{ t('exits.addDialog.groupType') }}</legend>
          <label v-for="g in TYPES" :key="g.type" class="add-option">
            <input v-model="type" class="add-radio" type="radio" name="add-exit-type" :value="g.type" :data-test="`type-${g.type}`" />
            <span>{{ t(g.key) }}</span>
          </label>
        </fieldset>
        <fieldset class="add-group">
          <legend class="add-legend">{{ t('exits.addDialog.groupMembers') }}</legend>
          <p v-if="!groups.length" class="add-hint">{{ t('exits.addDialog.noGroups') }}</p>
          <label v-for="g in choices()" :key="g" class="add-option">
            <input v-model="members" class="add-radio" type="checkbox" :value="g" :data-test="`member-${g}`" />
            <span class="add-member">{{ g === 'direct' ? t('exits.addDialog.direct') : g }}</span>
          </label>
        </fieldset>
      </template>

      <div class="add-actions">
        <button type="button" class="ui-btn" data-test="add-cancel" @click="emit('close')">{{ t('exits.addDialog.cancel') }}</button>
        <button type="submit" class="ui-btn ui-btn--tinted" :disabled="!name.trim() || (start === 'import' && !files.length)" data-test="add-next">{{ t('exits.addDialog.next') }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.add-dialog {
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

.add-dialog::backdrop {
  background: var(--scrim);
  backdrop-filter: blur(2px);
}

.add-exit {
  display: flex;
  flex-direction: column;
  gap: 16px;
  --add-pad: 24px;
  padding: var(--add-pad);
}

.add-title {
  font-size: 1.05rem;
  font-weight: 600;
}

.add-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.add-label {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.add-input {
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.86rem;
}

.add-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.add-legend {
  padding: 0 6px;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.add-hint {
  margin: 0 0 4px 26px;
  font-size: 0.76rem;
  color: var(--text-muted);
}

.add-option {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
  font-size: 0.86rem;
  cursor: pointer;
}

.add-radio {
  accent-color: var(--accent);
}

.add-member {
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
}

/* Pinned to the dialog's bottom edge while the choices above scroll, as the review dialog's is. */
.add-actions {
  position: sticky;
  bottom: 0;
  z-index: 1;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  /* Bleeds to the dialog's edges by its padding, which narrows on phones. */
  margin: 0 calc(-1 * var(--add-pad)) calc(-1 * var(--add-pad));
  padding: 14px var(--add-pad) max(var(--add-pad), env(safe-area-inset-bottom, 0px));
  border-top: 1px solid var(--border);
  background: var(--bg-surface);
}

@media (max-width: 768px), (pointer: coarse) {
  .add-option,
  .add-input {
    min-height: 44px;
  }
}

@media (max-width: 480px) {
  .add-exit {
    --add-pad: 16px;
  }
}
</style>
