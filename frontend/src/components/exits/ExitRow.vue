<script setup lang="ts">
// One exit in the list: its name, source and type, a line per member, the controller's live
// pick, and the entries that use it, with the actions its source allows. Panel rows open their
// form; YAML editor rows offer Adopt; main.yaml rows are read-only.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import EntryRowDraft from '../config/EntryRowDraft.vue'
import type { RouteLocationRaw } from 'vue-router'
import type { EntryAction } from '../../composables/useEntriesPage'
import type { EntryRow } from '../../types/hub'

/** An entry that uses a group, and where to go to change it (null: main.yaml, the panel never writes it). */
export interface UseRef {
  key: string
  text: string
  source: EntryRow['source']
  to: RouteLocationRaw | null
}

export interface ExitItem {
  key: string
  row: EntryRow
  /** A draft of the row in this browser: the row shows its marker. */
  draft?: boolean
  label: string
  named: boolean
  /** Round robin, Selector, URL test or Fallback (an unknown type as written). */
  typeLabel: string
  members: string[]
  /** The controller's current choice, where shoes has one. */
  /** `keypath` is the sentence (`exits.pick.*`), `name` what the controller reports, set in mono. */
  pick: { keypath: string; name: string; link: string; linkLabel: string } | null
  usedBy: UseRef[]
  canUp: boolean
  canDown: boolean
}

const props = defineProps<{ item: ExitItem; selected: boolean; adoptable: boolean; busy: boolean }>()
const emit = defineEmits<{ action: [EntryAction] }>()
const { t } = useI18n()

const row = computed(() => props.item.row)
const panel = computed(() => row.value.source === 'panel')
const disabled = computed(() => panel.value && row.value.enabled === false)
const hintId = computed(() => `exit-hint-${props.item.key.replace(/[^a-z0-9]/gi, '-')}`)
</script>

<template>
  <li class="exit" :class="{ 'exit--selected': selected, 'exit--off': disabled }" :aria-current="selected ? 'true' : undefined" data-test="exit-row">
    <div class="exit-head">
      <button v-if="panel" type="button" class="exit-name exit-name--link touch-target" :disabled="busy" @click="emit('action', 'edit')">{{ item.label }}</button>
      <span v-else class="exit-name">{{ item.label }}</span>
      <span class="exit-chip exit-type" data-test="exit-type">{{ item.typeLabel }}</span>
      <span class="exit-chip" :data-source="row.source" data-test="exit-source">{{ t(`listeners.source.${row.source}`) }}</span>
      <span v-if="disabled" class="exit-chip" data-test="exit-disabled"><span class="off-shape" aria-hidden="true" />{{ t('listeners.disabled') }}</span>
    </div>

    <ul v-if="item.members.length" class="exit-members" :aria-label="t('exits.members')">
      <li v-for="(m, i) in item.members" :key="i" class="exit-member" data-test="exit-member">{{ m }}</li>
    </ul>
    <p v-else class="exit-hint">{{ t('exits.noMembers') }}</p>

    <p v-if="item.pick && !disabled" class="exit-pick" data-test="exit-pick">
      <span class="pick-dot" aria-hidden="true" />
      <i18n-t :keypath="item.pick.keypath" tag="span" scope="global">
        <template #name><span class="pick-name">{{ item.pick.name }}</span></template>
      </i18n-t>
      <RouterLink :to="item.pick.link" class="exit-link exit-link--page touch-target" :aria-label="item.pick.linkLabel">{{ t('nav.proxies') }}</RouterLink>
    </p>

    <p v-if="item.usedBy.length" class="exit-used" data-test="exit-used-by">
      <span class="exit-used-label">{{ t('exits.usedBy.label') }}</span>
      <!-- Each user and its comma are one flex item, so the comma sits against the name; the comma is read out too, so the users don't run together. -->
      <span v-for="(u, i) in item.usedBy" :key="u.key" class="exit-use" data-test="exit-use"
        ><RouterLink v-if="u.to" :to="u.to" class="exit-link touch-target">{{ u.text }}</RouterLink><span v-else class="exit-use-name">{{ u.text }}</span
        ><template v-if="i < item.usedBy.length - 1">,</template></span
      >
    </p>

    <EntryRowDraft v-if="panel && item.draft" :label="item.label" :busy="busy" @resume="emit('action', 'resumeDraft')" @discard="emit('action', 'discardDraft')" />
    <div v-if="panel" class="exit-actions" role="group" :aria-label="t('listeners.actions.label', { name: item.label })">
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
      <small v-if="disabled" :id="hintId" class="exit-hint">{{ t('listeners.toYamlDisabled') }}</small>
    </div>
    <div v-else-if="row.source === 'custom' && adoptable && row.entry" class="exit-actions">
      <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="busy" data-test="action-adopt" @click="emit('action', 'adopt')">{{ t('listeners.actions.adopt') }}</button>
    </div>
    <p v-else-if="row.source === 'main'" class="exit-hint">{{ t('listeners.readOnly') }}</p>
  </li>
</template>

<style scoped>
.exit {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
  border-left: 3px solid transparent;
}

.exit--selected {
  border-left-color: var(--accent);
  background: var(--accent-glow);
}

.exit-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  min-width: 0;
}

.exit-name {
  font-family: var(--font-mono);
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.exit-name--link {
  padding: 0;
  border: none;
  background: none;
  cursor: pointer;
  text-align: left;
}

.exit-name--link:hover:not(:disabled) {
  color: var(--accent);
  text-decoration: underline;
}

.exit-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 0.7rem;
  color: var(--text-secondary);
}

.exit-chip[data-source='panel'] {
  border-color: var(--border-accent);
}

.exit-type {
  color: var(--text-primary);
}

.off-shape {
  width: 8px;
  height: 8px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
}

.exit-members {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.exit-member {
  position: relative;
  padding-left: 14px;
  font-family: var(--font-mono);
  font-size: 0.76rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

/* A patch lead from the group to each member. */
.exit-member::before {
  content: '';
  position: absolute;
  left: 2px;
  top: 0.55em;
  width: 7px;
  border-top: 1px solid var(--border);
}

.exit--off .exit-member {
  color: var(--text-muted);
}

.exit-pick,
.exit-used {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
  margin: 0;
  font-size: 0.78rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
  min-width: 0;
}

.exit-pick {
  color: var(--text-primary);
}

/* What the controller reports is the machine voice; the sentence around it is the panel's. */
.pick-name {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.pick-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
}

.exit-used-label {
  color: var(--text-muted);
}

.exit-use-name {
  font-family: var(--font-mono);
}

.exit-link {
  color: var(--accent);
  font-family: var(--font-mono);
  text-decoration: none;
}

/* The page's name is a label, not a value. */
.exit-link--page {
  font-family: var(--font-display);
}

.exit-link:hover {
  text-decoration: underline;
}

.exit-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.exit-hint {
  margin: 0;
  font-size: 0.74rem;
  color: var(--text-muted);
}

@media (max-width: 480px) {
  .exit {
    padding: 12px 8px;
  }
}
</style>
