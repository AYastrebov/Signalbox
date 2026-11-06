<script setup lang="ts">
// An exit's members (`client_proxies`, or its alias `client_proxy`): one card per member, in
// order, each either a reference to another group by name (every client group from every
// source, plus the built-in `direct`) or an inline client (ClientCard). shoes takes one member
// or a list (groups.rs:81, OneOrSome); a single member stays a single value while it is the only
// one, as WebSocket targets do. Members move up and down, since order is a fallback's priority
// and a round robin's rotation.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj } from '../../forms/field-shape'
import { clientProtocolSpec } from '../../forms/registry'
import ClientCard from './ClientCard.vue'
import { pathOf, useForm, useProblems } from './context'
import FieldShell from './FieldShell.vue'

const props = defineProps<{
  value: unknown
  /** The path to the members, ending with the key they sit under. */
  segments: string[]
  /** A selector: its inline members need a name (catalog.rs:301-306). */
  selector: boolean
}>()
const emit = defineEmits<{ update: [unknown] }>()
const { t } = useI18n()
const form = useForm()

const single = computed(() => props.value !== undefined && props.value !== null && !Array.isArray(props.value))
const list = computed<unknown[]>(() => (Array.isArray(props.value) ? props.value : single.value ? [props.value] : []))
// A single member sits right under the key; a list's under its index.
const at = (i: number) => (single.value ? props.segments : [...props.segments, String(i)])

const groupNames = computed(() => [...form.clientGroups.keys(), 'direct'])
const refChoices = (current: string) => (groupNames.value.includes(current) || current === '' ? groupNames.value : [...groupNames.value, current])

// The list's own problems (none, or repeats); a single member's land on its card instead.
const listProblems = useProblems(() => (single.value ? [] : [pathOf(props.segments)]))
// The reference cards' problems (an unknown group, a cycle, a repeat), one claim for them all.
const refPaths = computed(() => list.value.flatMap((m, i) => (typeof m === 'string' ? [pathOf(at(i))] : [])))
const refProblems = useProblems(() => refPaths.value)
const refShown = (i: number) => refProblems.shown().filter((p) => p.path === pathOf(at(i)))

function legend(m: unknown, i: number): string {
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

function write(items: unknown[]) {
  emit('update', single.value && items.length === 1 ? items[0] : items)
}
const set = (i: number, v: unknown) => write(list.value.map((x, j) => (j === i ? v : x)))
function remove(i: number) {
  keys.splice(i, 1)
  // An emptied list stays a list, for the schema check to flag: a group needs a member.
  emit('update', list.value.filter((_, j) => j !== i))
}
function move(i: number, to: number) {
  if (to < 0 || to >= list.value.length) return
  keyOf(Math.max(i, to))
  ;[keys[i], keys[to]] = [keys[to], keys[i]]
  const items = [...list.value]
  ;[items[i], items[to]] = [items[to], items[i]]
  emit('update', items)
}
// A second member turns a single value into a list.
const add = (member: unknown) => emit('update', [...list.value, member])
function addGroup() {
  const taken = new Set(list.value.filter((m): m is string => typeof m === 'string'))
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
      <legend class="member-legend">{{ legend(m, i) }}</legend>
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
      <FieldShell
        v-if="typeof m === 'string'"
        :path="pathOf(at(i))"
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
            :value="m"
            :aria-describedby="describedby"
            :aria-invalid="invalid"
            @change="set(i, ($event.target as HTMLSelectElement).value)"
          >
            <option v-if="m === ''" value="" disabled>{{ t('forms.member.groupPick') }}</option>
            <option v-for="n in refChoices(m)" :key="n" :value="n">{{ n }}</option>
          </select>
        </template>
      </FieldShell>
      <ClientCard v-else :value="isObj(m) ? m : {}" :segments="at(i)" @update="set(i, $event)" />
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
