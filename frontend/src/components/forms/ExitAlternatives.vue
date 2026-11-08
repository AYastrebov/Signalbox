<script setup lang="ts">
// A DNS server's "One of these exits" route (specs/28-shoes-0.3.7.md, "Panel → DNS"): exits by
// name, each its own one-hop alternative, written `[{chain: [a]}, {chain: [b]}]` by the card.
// shoes builds one round-robin group of them (dns/builder.rs:1083-1091 at v0.3.7): each new
// connection to the server takes the next exit (client_proxy_chain.rs:804-805). The order only
// says which one goes first, so there is no Up and Down. The hop checks run in the form
// (dnsGroupRules); each exit shows its own, and the list the route's own (UDP, H3).
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { pathOf, useForm, useProblems } from './context'

const props = defineProps<{
  names: string[]
  /** The path to the route (`client_chain`). */
  segments: string[]
}>()
const emit = defineEmits<{ update: [string[]] }>()
const { t } = useI18n()
const form = useForm()

const groupNames = computed(() => [...form.clientGroups.keys()])
/** The exits to pick from, with the current one even when no source defines it (it is flagged). */
const choices = (current: string) => (current === '' || groupNames.value.includes(current) ? groupNames.value : [...groupNames.value, current])

const path = computed(() => pathOf(props.segments))
const itemPath = (i: number) => `${path.value}.${i}`
const under = (p: string, base: string) => p === base || p.startsWith(`${base}.`)
const problems = useProblems(() => path.value, true)
const listShown = () => problems.shown().filter((p) => p.path === path.value)
const itemShown = (i: number) => problems.shown().filter((p) => under(p.path, itemPath(i)))
const uid = useId()
const problemId = (i: number) => `${uid}-alt-${i}-problem`
const listProblemId = `${uid}-alt-problem`

// A stable key per item, so removing one doesn't hand its state to another.
let next = 0
const keys: number[] = []
const keyOf = (i: number) => {
  while (keys.length <= i) keys.push(++next)
  return keys[i]
}

function write(names: string[]) {
  problems.touch()
  emit('update', names)
}
const set = (i: number, name: string) => write(props.names.map((n, j) => (j === i ? name : n)))
function remove(i: number) {
  keys.splice(i, 1)
  write(props.names.filter((_, j) => j !== i))
}
const add = () => write([...props.names, groupNames.value.find((n) => !props.names.includes(n)) ?? groupNames.value[0] ?? ''])
</script>

<template>
  <section class="alts" :data-alternatives="path">
    <h3 class="alts-title">{{ t('forms.dnsServer.alternatives.title') }}</h3>
    <div v-if="listShown().length" :id="listProblemId">
      <p v-for="(p, k) in listShown()" :key="k" class="alts-problem" :role="problems.submitted.value ? 'alert' : undefined">
        {{ t(p.messageKey, p.params ?? {}) }}
      </p>
    </div>
    <div v-for="(name, i) in names" :key="keyOf(i)" class="alt" :data-alternative="i">
      <div class="alt-row">
        <select
          class="form-input"
          data-alternative-exit
          :value="name"
          :aria-label="t('forms.dnsServer.alternatives.exitLabel', { n: i + 1 })"
          :aria-describedby="itemShown(i).length ? problemId(i) : listShown().length ? listProblemId : undefined"
          :aria-invalid="itemShown(i).length > 0 || listShown().length > 0"
          @change="set(i, ($event.target as HTMLSelectElement).value)"
        >
          <option v-for="n in choices(name)" :key="n" :value="n">{{ n }}</option>
        </select>
        <button
          type="button"
          class="ui-btn ui-btn--ghost ui-btn--small"
          data-alternative-remove
          :disabled="names.length === 1"
          :aria-label="t('forms.dnsServer.alternatives.removeLabelled', { n: i + 1 })"
          @click="remove(i)"
        >
          {{ t('forms.target.remove') }}
        </button>
      </div>
      <div v-if="itemShown(i).length" :id="problemId(i)">
        <p v-for="(p, k) in itemShown(i)" :key="k" class="alts-problem" :role="problems.submitted.value ? 'alert' : undefined">
          {{ t(p.messageKey, p.params ?? {}) }}
        </p>
      </div>
    </div>
    <div>
      <button type="button" class="ui-btn ui-btn--tinted" data-alternative-add @click="add">{{ t('forms.dnsServer.alternatives.add') }}</button>
    </div>
  </section>
</template>

<style scoped>
.alts {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  min-width: 0;
}

.alts-title {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.alts-problem {
  margin-top: 4px;
  font-size: 0.78rem;
  color: var(--danger);
}

.alt {
  min-width: 0;
}

.alt-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.alt-row > .form-input {
  flex: 1 1 0;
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

.alt-row > .form-input[aria-invalid='true'] {
  border-color: var(--danger-border);
}

.alt-row > .ui-btn {
  flex: none;
}

/* Touch screens: full-size controls (The Thumb Rule). */
@media (max-width: 768px), (pointer: coarse) {
  .alt-row > .form-input {
    min-height: 44px;
  }
}
</style>
