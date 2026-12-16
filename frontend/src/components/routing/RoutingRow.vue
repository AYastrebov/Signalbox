<script setup lang="ts">
// One rule group, rule-set group or DNS group in the list: its name, kind and source, a one-line summary, and
// the entries that use it, with the actions its source allows. A rule group opens to its rules, each
// with what goes by it now from every listener that has the group (specs/37-exits-and-routing.md). Panel rows show Edit and put
// the rest behind their More menu (row-menu.ts); YAML editor rows offer Adopt, and Reload shoes
// beside it; main.yaml rows are read-only. A rule-set group (`rule_source_group`) offers
// Reload shoes from every source, since shoes reads the files from disk (the hub runs it with
// --no-reload, so a replaced file waits for a reload). Groups are named, never placed, so
// there is no Up or Down: their order doesn't change what shoes does.
import { computed, shallowRef, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Load } from '../../utils/proxyLoad'
import ActionMenu from '../common/ActionMenu.vue'
import EntryRowDraft from '../config/EntryRowDraft.vue'
import { rowMenuItems } from '../config/row-menu'
import type { EntryAction } from '../../composables/useEntriesPage'
import type { EntryRow } from '../../types/hub'
import type { UseRef } from '../config/entry-link'
import type { RouteRule } from './listener-routes'
import RuleLines from './RuleLines.vue'

export type RoutingAction = EntryAction | 'reload'

export interface RoutingItem {
  key: string
  row: EntryRow
  /** A draft of the row in this browser: the row shows its marker. */
  draft?: boolean
  label: string
  named: boolean
  /** Rules, Rule-set files or DNS. */
  kindLabel: string
  summary: string
  usedBy: UseRef[]
  /** Nothing names it, in any source: false where that can't be known. */
  unused?: boolean
  /** A rule group's rules. */
  rules?: RouteRule[]
  /** Whether what goes by its rules can be told. */
  counted?: boolean
  /** A rule-set group shoes reads: Reload shoes reads its files again. */
  reload: boolean
}

const props = defineProps<{ item: RoutingItem; selected: boolean; adoptable: boolean; busy: boolean; /** What goes by each payload now. */ hits?: ReadonlyMap<string, Load> }>()
const emit = defineEmits<{ action: [RoutingAction] }>()
const { t } = useI18n()

const row = computed(() => props.item.row)
const panel = computed(() => row.value.source === 'panel')
const disabled = computed(() => panel.value && row.value.enabled === false)
const menu = computed(() => rowMenuItems(t, { off: disabled.value, reload: props.item.reload ? t('routing.reload.action') : null }))
const open = shallowRef(false)
const id = useId()
const choose = (a: RoutingAction) => emit('action', a)
</script>

<template>
  <li class="group" :class="{ 'group--selected': selected, 'group--off': disabled }" :aria-current="selected ? 'true' : undefined" data-test="routing-row">
    <div class="group-about">
      <div class="group-head">
        <button v-if="panel" type="button" class="routing-name routing-name--link touch-target" :disabled="busy" @click="emit('action', 'edit')">{{ item.label }}</button>
        <span v-else class="routing-name">{{ item.label }}</span>
        <span class="group-chip group-kind" data-test="routing-kind">{{ item.kindLabel }}</span>
        <span v-if="!panel" class="group-chip" :data-source="row.source" data-test="routing-source">{{ t(`listeners.source.${row.source}`) }}</span>
        <span v-if="disabled" class="group-chip" data-test="routing-disabled"><span class="off-shape" aria-hidden="true" />{{ t('listeners.disabled') }}</span>
      </div>

      <button v-if="item.rules?.length" type="button" class="group-summary group-toggle" :aria-expanded="open" :aria-controls="open ? id : undefined" :aria-label="`${t('routing.groupRules', { name: item.label })}: ${item.summary}`" data-test="routing-summary" @click="open = !open">
        <svg class="group-arrow" :class="{ 'group-arrow--open': open }" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M4.5 2.5L8 6l-3.5 3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span>{{ item.summary }}</span>
      </button>
      <p v-else class="group-summary" data-test="routing-summary">{{ item.summary }}</p>

      <p v-if="item.usedBy.length" class="group-used" data-test="routing-used-by">
        <span class="group-used-label">{{ t('exits.usedBy.label') }}</span>
        <!-- Each user and its comma are one flex item, so the comma sits against the name. -->
        <span v-for="(u, i) in item.usedBy" :key="u.key" class="group-use"
          ><RouterLink v-if="u.to" :to="u.to" class="group-link touch-target">{{ u.text }}</RouterLink><span v-else class="group-use-name">{{ u.text }}</span
          ><template v-if="i < item.usedBy.length - 1">,</template></span
        >
      </p>
      <p v-else-if="item.unused" class="group-used group-used-label" data-test="routing-unused">{{ t('exits.usedBy.none') }}</p>
    </div>

    <div v-if="panel" class="group-actions" role="group" :aria-label="t('listeners.actions.label', { name: item.label })">
      <button type="button" class="ui-btn ui-btn--small" :disabled="busy" data-test="action-edit" @click="emit('action', 'edit')">{{ t('listeners.actions.edit') }}</button>
      <ActionMenu :name="item.label" :items="menu" :disabled="busy" @select="choose" />
    </div>
    <div v-else-if="(row.source === 'custom' && adoptable && row.entry) || item.reload" class="group-actions">
      <button v-if="row.source === 'custom' && adoptable && row.entry" type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="busy" data-test="action-adopt" @click="emit('action', 'adopt')">
        {{ t('listeners.actions.adopt') }}
      </button>
      <button v-if="item.reload" type="button" class="ui-btn ui-btn--small" :disabled="busy" :aria-label="t('routing.reload.label', { name: item.label })" data-test="action-reload" @click="emit('action', 'reload')">
        {{ t('routing.reload.action') }}
      </button>
    </div>
    <p v-if="row.source === 'main'" class="group-hint">{{ t('listeners.readOnly') }}</p>
    <EntryRowDraft v-if="panel && item.draft" class="group-wide" :label="item.label" :busy="busy" @resume="emit('action', 'resumeDraft')" @discard="emit('action', 'discardDraft')" />
    <div v-if="open && item.rules" :id="id" class="group-wide">
      <RuleLines :runs="[{ group: null, rules: item.rules }]" :label="t('routing.groupRules', { name: item.label })" :hits="item.counted && hits ? hits : null" />
    </div>
  </li>
</template>

<style scoped>
.group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
  min-width: 0;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
  border-left: 3px solid transparent;
}

.group--selected {
  border-left-color: var(--accent);
  background: var(--accent-glow);
}

.group:last-child {
  border-bottom: none;
}

.group-about {
  display: flex;
  flex: 1 1 100%;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.group-wide {
  flex: 1 1 100%;
  min-width: 0;
}

.group-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  min-width: 0;
}

.routing-name {
  font-family: var(--font-mono);
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.routing-name--link {
  padding: 0;
  border: none;
  background: none;
  cursor: pointer;
  text-align: left;
}

.routing-name--link:hover:not(:disabled) {
  color: var(--accent);
  text-decoration: underline;
}

.group-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 0.7rem;
  color: var(--text-secondary);
}

.group-kind {
  color: var(--text-primary);
}

.off-shape {
  width: 8px;
  height: 8px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
}

.group-summary {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.76rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.group-toggle {
  display: flex;
  align-items: center;
  align-self: flex-start;
  gap: 8px;
  padding: 2px 0;
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;
}

.group-toggle:hover {
  color: var(--accent);
}

.group-arrow {
  flex: none;
  transition: transform 0.15s ease;
}

.group-arrow--open {
  transform: rotate(90deg);
}

.group--off .group-summary {
  color: var(--text-muted);
}

.group-used {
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

.group-used-label {
  color: var(--text-muted);
}

.group-use-name {
  font-family: var(--font-mono);
}

.group-link {
  color: var(--accent);
  font-family: var(--font-mono);
  text-decoration: none;
}

.group-link:hover {
  text-decoration: underline;
}

.group-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin-left: auto;
}

.group-hint {
  margin: 0;
  font-size: 0.74rem;
  color: var(--text-muted);
}

@container groups (min-width: 40rem) {
  .group-about {
    flex: 1 1 18rem;
  }
}

/* The links under it have taps of their own, which would cover this one's. */
@media (max-width: 768px), (pointer: coarse) {
  .group-toggle {
    min-height: 44px;
  }

  .group-toggle + .group-used {
    margin-top: 7px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .group-arrow {
    transition: none;
  }
}

@media (max-width: 480px) {
  .group {
    padding: 12px 8px;
  }
}
</style>
