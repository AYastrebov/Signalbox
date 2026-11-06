<script setup lang="ts">
// A WebSocket server's `targets`: one card per target, in order, each matching a path (and
// headers) and carrying its own protocol. shoes takes one target or a list; a single target
// stays a single object while it is the only one. Removing the last one leaves an empty
// list for the schema check to flag, since shoes needs at least one.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj, siblingsOf, type Obj } from '../../forms/field-shape'
import { WS_TARGET_FIELDS } from '../../forms/registry'
import { expand } from '../../lib/schema-walk'
import { pathOf, useForm } from './context'
import FieldGroup from './FieldGroup.vue'
import ProtocolSection from './ProtocolSection.vue'

const props = defineProps<{
  value: unknown
  /** The path to the list, ending with the key it sits under (`targets` or its alias `target`). */
  segments: string[]
  depth: number
}>()
const emit = defineEmits<{ update: [unknown] }>()
const { t } = useI18n()
const form = useForm()

const single = computed(() => isObj(props.value))
const list = computed<Obj[]>(() => (Array.isArray(props.value) ? props.value.map((x) => (isObj(x) ? x : {})) : isObj(props.value) ? [props.value] : []))
// A single target's fields sit right under the key; a list's under its index.
const at = (i: number) => (single.value ? props.segments : [...props.segments, String(i)])
const partsOf = (v: Obj) => expand({ $ref: '#/$defs/websocketServerTarget' }, siblingsOf(v), form.root)
const legend = (v: Obj) => t('forms.wsTarget.legend', { path: typeof v.matching_path === 'string' && v.matching_path ? v.matching_path : t('forms.wsTarget.anyPath') })

function write(next: Obj[]) {
  emit('update', single.value && next.length === 1 ? next[0] : next)
}
const set = (i: number, v: Obj) => write(list.value.map((x, j) => (j === i ? v : x)))
const remove = (i: number) => emit('update', list.value.filter((_, j) => j !== i))
const add = () => emit('update', [...list.value, { matching_path: `/ws${list.value.length ? list.value.length + 1 : ''}`, protocol: { type: 'vless' } }])

// A stable key per card, so removing one doesn't hand its local state to the next.
let next = 0
const keys: number[] = []
const keyOf = (i: number) => {
  while (keys.length <= i) keys.push(++next)
  return keys[i]
}
function removeAt(i: number) {
  keys.splice(i, 1)
  remove(i)
}
</script>

<template>
  <section class="ws" :data-section="pathOf(segments)">
    <h3 class="ws-title">{{ t('forms.field.wsTargets') }}</h3>
    <p class="ws-help">{{ t('forms.help.wsTargets') }}</p>
    <fieldset v-for="(target, i) in list" :key="keyOf(i)" class="ws-target" :data-ws-target="i">
      <legend class="ws-legend">{{ legend(target) }}</legend>
      <div class="ws-actions">
        <button
          type="button"
          class="ui-btn ui-btn--danger ui-btn--small"
          :aria-label="t('forms.wsTarget.removeLabelled', { path: target.matching_path ?? t('forms.wsTarget.anyPath') })"
          @click="removeAt(i)"
        >
          {{ t('forms.target.remove') }}
        </button>
      </div>
      <FieldGroup
        :value="target"
        :fields="WS_TARGET_FIELDS"
        :parts="partsOf(target)"
        :segments="at(i)"
        :name="`ws-target-${i}`"
        :custom="['protocol']"
        @update="set(i, $event)"
      >
        <template #field-protocol>
          <ProtocolSection
            :value="target.protocol"
            :segments="[...at(i), 'protocol']"
            :depth="depth + 1"
            parent="websocket"
            @update="set(i, { ...target, protocol: $event })"
          />
        </template>
      </FieldGroup>
    </fieldset>
    <div>
      <button type="button" class="ui-btn ui-btn--tinted" data-ws-add @click="add">{{ t('forms.wsTarget.add') }}</button>
    </div>
  </section>
</template>

<style scoped>
.ws {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

.ws-title {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.ws-help {
  margin-top: -8px;
  font-size: 0.75rem;
  color: var(--text-muted);
}

.ws-target {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  min-width: 0;
  margin: 0;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

.ws-legend {
  padding: 0 6px;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.ws-actions {
  display: flex;
  justify-content: flex-end;
}

@media (max-width: 480px) {
  .ws-target {
    padding: 12px;
  }
}
</style>
