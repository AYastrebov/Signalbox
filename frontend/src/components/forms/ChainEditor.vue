<script setup lang="ts">
// A chain of exits (specs/27-protocol-forms.md, "Routing a listener through exits"): hops in
// order, each one client group by name or a pool of them (`{ pool: [a, b] }`, a round robin at
// that hop). Hops name groups only, never inline clients: an exit is made once on the Exits page
// and reused. Hops move up and down, since the first hop is the one dialled first. The hop
// checks (chainRules, forms/exit-rules.ts) run in the form; each hop shows its own.
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj } from '../../forms/field-shape'
import { pathOf, useForm, useProblems } from './context'

const props = defineProps<{
  hops: unknown[]
  /** The path to the chain (a rule's `client_chain`). */
  segments: string[]
}>()
const emit = defineEmits<{ update: [unknown[]] }>()
const { t } = useI18n()
const form = useForm()

const groupNames = computed(() => [...form.clientGroups.keys()])
/** The groups to pick from, with the current one even when no source defines it (it is flagged). */
const choices = (current: string) => (current === '' || groupNames.value.includes(current) ? groupNames.value : [...groupNames.value, current])
const poolOf = (hop: unknown): string[] => (isObj(hop) && Array.isArray(hop.pool) ? (hop.pool as string[]) : [])

const path = computed(() => pathOf(props.segments))
const hopPath = (i: number) => `${path.value}.${i}`
const under = (p: string, base: string) => p === base || p.startsWith(`${base}.`)
// One claim for the chain and everything under it; each hop shows the problems under its path.
const problems = useProblems(() => path.value, true)
const chainShown = () => problems.shown().filter((p) => p.path === path.value)
const hopShown = (i: number) => problems.shown().filter((p) => under(p.path, hopPath(i)))
// A hop's problems describe its selects, as FieldShell links a field's.
const uid = useId()
const problemId = (i: number) => `${uid}-hop-${i}-problem`
const describedby = (i: number) => (hopShown(i).length ? problemId(i) : undefined)

// A stable key per hop, so removing or moving one doesn't hand its local state to another.
let next = 0
const keys: number[] = []
const keyOf = (i: number) => {
  while (keys.length <= i) keys.push(++next)
  return keys[i]
}

function write(hops: unknown[]) {
  problems.touch()
  emit('update', hops)
}
const set = (i: number, hop: unknown) => write(props.hops.map((h, j) => (j === i ? hop : h)))
function remove(i: number) {
  keys.splice(i, 1)
  // An emptied chain stays a list, for the chain check to flag.
  write(props.hops.filter((_, j) => j !== i))
}
function move(i: number, to: number) {
  if (to < 0 || to >= props.hops.length) return
  keyOf(Math.max(i, to))
  ;[keys[i], keys[to]] = [keys[to], keys[i]]
  const hops = [...props.hops]
  ;[hops[i], hops[to]] = [hops[to], hops[i]]
  write(hops)
}
/** The first group not in `taken`, else the first group. */
const fresh = (taken: string[]) => groupNames.value.find((n) => !taken.includes(n)) ?? groupNames.value[0] ?? ''
const addHop = () => write([...props.hops, fresh(props.hops.filter((h): h is string => typeof h === 'string'))])
const addPool = () => write([...props.hops, { pool: [fresh([])] }])
const setMember = (i: number, j: number, name: string) => set(i, { pool: poolOf(props.hops[i]).map((m, k) => (k === j ? name : m)) })
const addMember = (i: number) => set(i, { pool: [...poolOf(props.hops[i]), fresh(poolOf(props.hops[i]))] })
// An emptied pool stays, for the chain check to flag.
const removeMember = (i: number, j: number) => set(i, { pool: poolOf(props.hops[i]).filter((_, k) => k !== j) })
</script>

<template>
  <section class="chain" :data-chain="path">
    <h3 class="chain-title">{{ t('forms.chain.title') }}</h3>
    <p class="chain-help">{{ t('forms.chain.help') }}</p>
    <p v-for="(p, k) in chainShown()" :key="k" class="chain-problem" :role="problems.submitted.value ? 'alert' : undefined">
      {{ t(p.messageKey, p.params ?? {}) }}
    </p>
    <fieldset v-for="(hop, i) in hops" :key="keyOf(i)" class="hop" :data-hop="i">
      <legend class="hop-legend">{{ t(typeof hop === 'string' ? 'forms.chain.hopLegend' : 'forms.chain.poolLegend', { n: i + 1 }) }}</legend>
      <div class="hop-actions">
        <button type="button" class="ui-btn ui-btn--small" data-hop-up :disabled="i === 0" :aria-label="t('forms.chain.moveUpLabelled', { n: i + 1 })" @click="move(i, i - 1)">
          {{ t('forms.member.moveUp') }}
        </button>
        <button
          type="button"
          class="ui-btn ui-btn--small"
          data-hop-down
          :disabled="i === hops.length - 1"
          :aria-label="t('forms.chain.moveDownLabelled', { n: i + 1 })"
          @click="move(i, i + 1)"
        >
          {{ t('forms.member.moveDown') }}
        </button>
        <button type="button" class="ui-btn ui-btn--danger ui-btn--small" data-hop-remove :aria-label="t('forms.chain.removeLabelled', { n: i + 1 })" @click="remove(i)">
          {{ t('forms.target.remove') }}
        </button>
      </div>
      <select
        v-if="typeof hop === 'string'"
        class="form-input"
        data-hop-group
        :value="hop"
        :aria-label="t('forms.chain.groupLabel', { n: i + 1 })"
        :aria-describedby="describedby(i)"
        :aria-invalid="hopShown(i).length > 0"
        @change="set(i, ($event.target as HTMLSelectElement).value)"
      >
        <option v-for="n in choices(hop)" :key="n" :value="n">{{ n }}</option>
      </select>
      <template v-else>
        <div v-for="(m, j) in poolOf(hop)" :key="j" class="form-row pool-row">
          <select
            class="form-input"
            data-pool-member
            :value="m"
            :aria-label="t('forms.chain.memberLabel', { n: i + 1, m: j + 1 })"
            :aria-describedby="describedby(i)"
            :aria-invalid="hopShown(i).length > 0"
            @change="setMember(i, j, ($event.target as HTMLSelectElement).value)"
          >
            <option v-for="n in choices(m)" :key="n" :value="n">{{ n }}</option>
          </select>
          <button
            type="button"
            class="ui-btn ui-btn--ghost ui-btn--small"
            data-pool-remove
            :aria-label="t('forms.chain.removeMemberLabelled', { n: i + 1, m: j + 1 })"
            @click="removeMember(i, j)"
          >
            {{ t('forms.target.remove') }}
          </button>
        </div>
        <div>
          <button type="button" class="ui-btn ui-btn--small" data-pool-add @click="addMember(i)">{{ t('forms.chain.addMember') }}</button>
        </div>
      </template>
      <div v-if="hopShown(i).length" :id="problemId(i)" class="hop-problems">
        <p v-for="(p, k) in hopShown(i)" :key="k" class="chain-problem" :role="problems.submitted.value ? 'alert' : undefined">
          {{ t(p.messageKey, p.params ?? {}) }}
        </p>
      </div>
    </fieldset>
    <div class="chain-add">
      <button type="button" class="ui-btn ui-btn--tinted" data-chain-add-hop @click="addHop">{{ t('forms.chain.addHop') }}</button>
      <button type="button" class="ui-btn" data-chain-add-pool @click="addPool">{{ t('forms.chain.addPool') }}</button>
    </div>
  </section>
</template>

<style scoped>
.chain {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

.chain-title {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.chain-help {
  margin-top: -8px;
  font-size: 0.75rem;
  color: var(--text-muted);
}

.chain-problem {
  font-size: 0.78rem;
  color: var(--danger);
}

.hop {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
  margin: 0;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

.hop-legend {
  padding: 0 6px;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
}

.hop-actions,
.chain-add {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.hop-actions {
  justify-content: flex-end;
}

.pool-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.pool-row > .form-input {
  flex: 1 1 0;
}

.pool-row > .ui-btn {
  flex: none;
}

/* The hop selects sit outside a FieldShell, so they take its control style here (FieldShell.vue). */
.hop .form-input {
  width: 100%;
  min-width: 0;
  min-height: 40px;
  padding: 8px 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.82rem;
  transition: border-color 0.2s;
}

.hop .form-input:focus {
  outline: none;
  border-color: var(--accent);
}

.hop .form-input[aria-invalid='true'] {
  border-color: var(--danger-border);
}

@media (max-width: 480px) {
  .hop {
    padding: 12px;
  }
}

/* Touch screens: full-size controls (The Thumb Rule). */
@media (max-width: 768px), (pointer: coarse) {
  .hop .form-input {
    min-height: 44px;
  }
}
</style>
