<script setup lang="ts">
// A TLS container's `tls_targets` or `reality_targets` map: one card per server name, in the
// map's order, and a way to add one. An emptied map is removed.
import { computed, shallowRef, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj, renameKey, withKey, type Obj } from '../../forms/field-shape'
import TargetCard from './TargetCard.vue'

const props = defineProps<{
  kind: 'tls' | 'reality'
  value: unknown
  /** The path to the map, ending with the key it sits under (an alias if it came as one). */
  segments: string[]
  depth: number
}>()
const emit = defineEmits<{ update: [Obj | undefined] }>()
const { t } = useI18n()
const addId = useId()

const map = computed<Obj>(() => (isObj(props.value) ? props.value : {}))
const names = computed(() => Object.keys(map.value))
const title = computed(() => t(props.kind === 'reality' ? 'forms.field.realityTargets' : 'forms.field.tlsTargets'))
const help = computed(() => t(props.kind === 'reality' ? 'forms.help.realityTargets' : 'forms.help.tlsTargets'))

const fresh = (): Obj =>
  props.kind === 'reality' ? { dest: '', private_key: '', protocol: { type: 'vless' } } : { protocol: { type: 'vless' } }

const adding = shallowRef('')
const addError = shallowRef<string | null>(null)
function add() {
  const name = adding.value.trim()
  if (!name) addError.value = t('forms.target.nameRequired')
  else if (names.value.includes(name)) addError.value = t('forms.target.nameTaken', { name })
  else {
    addError.value = null
    adding.value = ''
    emit('update', withKey(map.value, name, fresh()))
  }
}

const out = (next: Obj) => emit('update', Object.keys(next).length ? next : undefined)

// A stable key per card, so a delete doesn't hand one card's local state (an open "More", a
// rename error, a revealed secret) to the next, and a rename doesn't remount the card.
let nextCard = 0
const cardIds = new Map<string, number>()
const cardKey = (name: string) => {
  let id = cardIds.get(name)
  if (id === undefined) cardIds.set(name, (id = ++nextCard))
  return id
}
function rename(from: string, to: string) {
  const id = cardIds.get(from)
  cardIds.delete(from)
  if (id !== undefined) cardIds.set(to, id)
  out(renameKey(map.value, from, to))
}
function remove(name: string) {
  cardIds.delete(name)
  out(withKey(map.value, name, undefined))
}
</script>

<template>
  <section class="targets" :data-targets="kind">
    <h3 class="targets-title">{{ title }}</h3>
    <p class="targets-help">{{ help }}</p>
    <TargetCard
      v-for="name in names"
      :key="cardKey(name)"
      :kind="kind"
      :server-name="name"
      :value="isObj(map[name]) ? (map[name] as Obj) : {}"
      :taken="names.filter((n) => n !== name)"
      :segments="segments"
      :depth="depth"
      @update="out(withKey(map, name, $event))"
      @rename="rename(name, $event)"
      @remove="remove(name)"
    />
    <div class="targets-add">
      <label class="targets-add-label" :for="addId">{{ t('forms.target.newName') }}</label>
      <div class="targets-add-row">
        <input
          :id="addId"
          v-model="adding"
          class="targets-add-input"
          type="text"
          :aria-invalid="!!addError"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          @keydown.enter.prevent="add"
        />
        <button type="button" class="ui-btn ui-btn--tinted" @click="add">
          {{ t(kind === 'reality' ? 'forms.target.addReality' : 'forms.target.addTls') }}
        </button>
      </div>
      <p class="targets-add-error" aria-live="polite">{{ addError ?? '' }}</p>
    </div>
  </section>
</template>

<style scoped>
.targets {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

.targets-title {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.targets-help {
  margin-top: -8px;
  font-size: 0.75rem;
  color: var(--text-muted);
}

.targets-add {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.targets-add-label {
  font-size: 0.8rem;
  font-weight: 500;
  color: var(--text-secondary);
}

.targets-add-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.targets-add-input {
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
}

.targets-add-input:focus {
  outline: none;
  border-color: var(--accent);
}

.targets-add-error {
  font-size: 0.78rem;
  color: var(--danger);
}

@media (max-width: 768px), (pointer: coarse) {
  .targets-add-input {
    min-height: 44px;
  }
}
</style>
