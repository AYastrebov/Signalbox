<script setup lang="ts">
// A ShadowTLS target's `handshake`, in shoes' two forms (server.rs:639-690 at v0.3.7): remote,
// a real TLS server's `address`, unless `cert` or `key` is set, then local, a certificate of
// the operator's own. The mode picker switches between them; each mode's last fields come
// back when the operator switches back, for the session.
import { computed, shallowReactive, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj, siblingsOf, type Obj } from '../../forms/field-shape'
import { SHADOWTLS_LOCAL_FIELDS, SHADOWTLS_REMOTE_FIELDS } from '../../forms/registry'
import { expand } from '../../lib/schema-walk'
import { pathOf, useForm } from './context'
import FieldGroup from './FieldGroup.vue'

type Mode = 'remote' | 'local'

const props = defineProps<{
  value: unknown
  /** The target's server name, for a new remote handshake's address. */
  serverName: string
  segments: string[]
}>()
const emit = defineEmits<{ update: [Obj] }>()
const { t } = useI18n()
const form = useForm()
const id = useId()

const obj = computed<Obj>(() => (isObj(props.value) ? props.value : {}))
const mode = computed<Mode>(() => ('cert' in obj.value || 'key' in obj.value ? 'local' : 'remote'))
const fields = computed(() => (mode.value === 'local' ? SHADOWTLS_LOCAL_FIELDS : SHADOWTLS_REMOTE_FIELDS))
const parts = computed(() => expand({ $ref: '#/$defs/shadowTlsHandshake' }, siblingsOf(obj.value), form.root))

const memory = shallowReactive(new Map<Mode, Obj>())
function pick(next: Mode) {
  if (next === mode.value) return
  memory.set(mode.value, obj.value)
  emit('update', memory.get(next) ?? (next === 'local' ? { cert: '', key: '' } : { address: `${props.serverName}:443` }))
}
</script>

<template>
  <fieldset class="handshake" :data-section="pathOf(segments)">
    <legend class="handshake-title">{{ t('forms.field.handshake') }}</legend>
    <p class="handshake-help">{{ t('forms.help.handshake') }}</p>
    <div class="handshake-mode" role="radiogroup" :aria-label="t('forms.handshake.mode')">
      <label v-for="m in (['remote', 'local'] as const)" :key="m" class="handshake-choice" :for="`${id}-${m}`">
        <input :id="`${id}-${m}`" class="handshake-radio" type="radio" :name="id" :value="m" :checked="mode === m" @change="pick(m)" />
        <span>{{ t(m === 'remote' ? 'forms.handshake.remote' : 'forms.handshake.local') }}</span>
      </label>
    </div>
    <FieldGroup
      :key="mode"
      :value="obj"
      :fields="fields"
      :parts="parts"
      :segments="segments"
      :name="pathOf(segments)"
      @update="emit('update', $event)"
    />
  </fieldset>
</template>

<style scoped>
.handshake {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
  margin: 0;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.handshake-title {
  padding: 0 6px;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.handshake-help {
  font-size: 0.75rem;
  color: var(--text-muted);
}

.handshake-mode {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
}

.handshake-choice {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  font-size: 0.85rem;
  color: var(--text-primary);
  cursor: pointer;
}

.handshake-radio {
  accent-color: var(--accent);
}

@media (max-width: 768px), (pointer: coarse) {
  .handshake-choice {
    min-height: 44px;
  }
}

@media (max-width: 480px) {
  .handshake {
    padding: 10px;
  }
}
</style>
