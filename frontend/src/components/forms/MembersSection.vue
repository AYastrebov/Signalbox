<script setup lang="ts">
// An exit's members (`client_chains`, shoes 0.3.7): one card per member, in order, each its own
// alternative written `{chain: [m]}` (groups.rs:81-104 at v0.3.7). A member's one hop is either a
// reference to another group by name (every client group from every source, plus the built-in
// `direct`) or an inline client (ClientCard). A member the cards can't express as one hop (a chain
// of several hops, a pool, a named chain) is a YAML card, kept as written until the operator types
// (MatchYaml). The page opens a group with its members already wrapped (asWritten), so this
// section always writes a list. Members move up and down, since order is a round robin's rotation
// and a selector's first pick.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj } from '../../forms/field-shape'
import { editableHop, wrapHop } from '../../forms/group-members'
import { clientProtocolSpec } from '../../forms/registry'
import ClientCard from './ClientCard.vue'
import { pathOf, useForm, useProblems } from './context'
import FieldShell from './FieldShell.vue'
import MatchYaml from './MatchYaml.vue'

const props = defineProps<{
  value: unknown
  /** The path to the members, ending with the key they sit under. */
  segments: string[]
  /** A selector: its members need a name (catalog.rs:233-236 at v0.3.7). */
  selector: boolean
}>()
const emit = defineEmits<{ update: [unknown] }>()
const { t } = useI18n()
const form = useForm()

const list = computed<unknown[]>(() => (Array.isArray(props.value) ? props.value : props.value === undefined || props.value === null ? [] : [props.value]))
const at = (i: number) => [...props.segments, String(i)]
const hopAt = (i: number) => [...at(i), 'chain', '0']
const hops = computed(() => list.value.map(editableHop))

const groupNames = computed(() => [...form.clientGroups.keys(), 'direct'])
const refChoices = (current: string) => (groupNames.value.includes(current) || current === '' ? groupNames.value : [...groupNames.value, current])

// The list's own problems (none, or no members).
const listProblems = useProblems(() => pathOf(props.segments))
// A member's own problems (a repeat, a selector member without a name), for the cards the form edits.
const memberPaths = computed(() => list.value.flatMap((_, i) => (hops.value[i] !== undefined ? [pathOf(at(i))] : [])))
const memberProblems = useProblems(() => memberPaths.value)
const memberShown = (i: number) => memberProblems.shown().filter((p) => p.path === pathOf(at(i)))
// The reference cards' problems (an unknown group, a cycle), one claim for them all.
const refPaths = computed(() => list.value.flatMap((_, i) => (typeof hops.value[i] === 'string' ? [pathOf(hopAt(i))] : [])))
const refProblems = useProblems(() => refPaths.value)
const refShown = (i: number) => refProblems.shown().filter((p) => p.path === pathOf(hopAt(i)))

function legend(i: number): string {
  const m = hops.value[i]
  if (m === undefined) return t('forms.member.yamlLegend', { n: i + 1 })
  if (typeof m === 'string') return t('forms.member.groupLegend', { name: m })
  if (isObj(m) && typeof m.name === 'string' && m.name) return t('forms.member.clientLegendNamed', { n: i + 1, name: m.name })
  const p = isObj(m) && isObj(m.protocol) && typeof m.protocol.type === 'string' ? clientProtocolSpec(m.protocol.type) : undefined
  return p ? t('forms.member.clientLegendProtocol', { n: i + 1, protocol: t(p.clientTitleKey ?? p.titleKey) }) : t('forms.member.clientLegend', { n: i + 1 })
}

// A stable key per card, so removing or moving one doesn't hand its local state to another.
let next = 0
const keys: number[] = []
const keyOf = (i: number) => {
  while (keys.length <= i) keys.push(++next)
  return keys[i]
}

const set = (i: number, v: unknown) => emit('update', list.value.map((x, j) => (j === i ? v : x)))
const setHop = (i: number, hop: unknown) => set(i, wrapHop(hop))
function remove(i: number) {
  keys.splice(i, 1)
  // An emptied list stays a list, for the rules to flag: a group needs a member.
  emit('update', list.value.filter((_, j) => j !== i))
}
// Emptying a YAML card removes its member.
const setYaml = (i: number, v: unknown) => (v === undefined ? remove(i) : set(i, v))
function move(i: number, to: number) {
  if (to < 0 || to >= list.value.length) return
  keyOf(Math.max(i, to))
  ;[keys[i], keys[to]] = [keys[to], keys[i]]
  const items = [...list.value]
  ;[items[i], items[to]] = [items[to], items[i]]
  emit('update', items)
}
const add = (hop: unknown) => emit('update', [...list.value, wrapHop(hop)])
function addGroup() {
  const taken = new Set(hops.value.filter((m): m is string => typeof m === 'string'))
  add(groupNames.value.find((n) => !taken.has(n)) ?? 'direct')
}
const addClient = () => add({ address: '', protocol: { type: 'vless' } })
</script>

<template>
  <section class="members" :data-section="pathOf(segments)">
    <h3 class="members-title">{{ t('forms.field.groupMembers') }}</h3>
    <p class="members-help">{{ t(selector ? 'forms.member.selectorHelp' : 'forms.help.groupMembers') }}</p>
    <p v-for="(p, i) in listProblems.shown()" :key="i" class="members-error" :role="listProblems.submitted.value ? 'alert' : undefined">
      {{ t(p.messageKey, p.params ?? {}) }}
    </p>
    <fieldset v-for="(m, i) in list" :key="keyOf(i)" class="member" :data-member="i">
      <legend class="member-legend">{{ legend(i) }}</legend>
      <div class="member-actions">
        <button type="button" class="ui-btn ui-btn--small" data-member-up :disabled="i === 0" :aria-label="t('forms.member.moveUpLabelled', { n: i + 1 })" @click="move(i, i - 1)">
          {{ t('forms.member.moveUp') }}
        </button>
        <button
          type="button"
          class="ui-btn ui-btn--small"
          data-member-down
          :disabled="i === list.length - 1"
          :aria-label="t('forms.member.moveDownLabelled', { n: i + 1 })"
          @click="move(i, i + 1)"
        >
          {{ t('forms.member.moveDown') }}
        </button>
        <button type="button" class="ui-btn ui-btn--danger ui-btn--small" data-member-remove :aria-label="t('forms.member.removeLabelled', { n: i + 1 })" @click="remove(i)">
          {{ t('forms.target.remove') }}
        </button>
      </div>
      <p v-for="(p, j) in memberShown(i)" :key="j" class="members-error" :role="memberProblems.submitted.value ? 'alert' : undefined">
        {{ t(p.messageKey, p.params ?? {}) }}
      </p>
      <FieldShell
        v-if="typeof hops[i] === 'string'"
        :path="pathOf(hopAt(i))"
        :label="t('forms.member.group')"
        :help="t('forms.member.groupHelp')"
        :problems="refShown(i)"
        :submitted="refProblems.submitted.value"
        @touch="refProblems.touch()"
      >
        <template #default="{ id, describedby, invalid }">
          <select
            :id="id"
            class="form-input"
            data-member-ref
            :value="hops[i]"
            :aria-describedby="describedby"
            :aria-invalid="invalid"
            @change="setHop(i, ($event.target as HTMLSelectElement).value)"
          >
            <option v-if="hops[i] === ''" value="" disabled>{{ t('forms.member.groupPick') }}</option>
            <option v-for="n in refChoices(hops[i] as string)" :key="n" :value="n">{{ n }}</option>
          </select>
        </template>
      </FieldShell>
      <ClientCard v-else-if="isObj(hops[i])" :value="hops[i] as Record<string, unknown>" :segments="hopAt(i)" @update="setHop(i, $event)" />
      <MatchYaml v-else data-member-yaml :value="m" :segments="at(i)" :label="t('forms.member.yaml', { n: i + 1 })" :help="t('forms.member.yamlHelp')" @update="setYaml(i, $event)" />
    </fieldset>
    <div class="members-add">
      <button type="button" class="ui-btn ui-btn--tinted" data-member-add-client @click="addClient">{{ t('forms.member.addClient') }}</button>
      <button type="button" class="ui-btn" data-member-add-group @click="addGroup">{{ t('forms.member.addGroup') }}</button>
    </div>
  </section>
</template>

<style scoped>
.members {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

.members-title {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.members-help {
  margin-top: -8px;
  font-size: 0.75rem;
  color: var(--text-muted);
}

.members-error {
  font-size: 0.78rem;
  color: var(--danger);
}

.member {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  min-width: 0;
  margin: 0;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

.member-legend {
  padding: 0 6px;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.member-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
}

.members-add {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

@media (max-width: 480px) {
  .member {
    padding: 12px;
  }
}
</style>
