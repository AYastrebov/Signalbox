<script setup lang="ts">
// The ports for users' copies of a listener (specs/31-users.md).
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { MAX_USER_PORTS, readPorts } from '../../forms/user-sharing'

const props = defineProps<{ udp: boolean }>()
const first = defineModel<string | number>('first', { required: true })
const last = defineModel<string | number>('last', { required: true })
const { t } = useI18n()
const uid = useId()

const ports = computed(() => readPorts(first.value, last.value))
const help = computed(() => {
  const p = ports.value
  if (!p) return t('listeners.users.portsBad', { max: MAX_USER_PORTS })
  const n = p.last - p.first + 1
  return t('listeners.users.portsHelp', { n, protocol: props.udp ? 'UDP' : 'TCP' }, n)
})
</script>

<template>
  <fieldset class="ports" :aria-describedby="`${uid}-help`">
    <legend class="ports-label">{{ t('listeners.users.ports') }}</legend>
    <div class="ports-range">
      <input v-model="first" class="ports-input" type="text" inputmode="numeric" autocomplete="off" maxlength="5" :aria-label="t('listeners.users.firstPort')" :aria-invalid="!ports" :aria-describedby="`${uid}-help`" data-test="lu-first" />
      <span aria-hidden="true">–</span>
      <input v-model="last" class="ports-input" type="text" inputmode="numeric" autocomplete="off" maxlength="5" :aria-label="t('listeners.users.lastPort')" :aria-invalid="!ports" :aria-describedby="`${uid}-help`" data-test="lu-last" />
    </div>
    <small :id="`${uid}-help`" class="ports-help" :class="{ 'ports-help--bad': !ports }" data-test="lu-ports-help">{{ help }}</small>
  </fieldset>
</template>

<style scoped>
.ports {
  margin: 0;
  padding: 0;
  border: none;
  min-width: 0;
}

.ports-label {
  padding: 0;
  margin-bottom: 6px;
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.ports-range {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ports-input {
  width: 6rem;
  min-height: 44px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.85rem;
}

.ports-input[aria-invalid='true'] {
  border-color: var(--danger-border);
}

.ports-help {
  display: block;
  margin-top: 6px;
  font-size: 0.78rem;
  line-height: 1.45;
  color: var(--text-muted);
}

.ports-help--bad {
  color: var(--danger);
}

/* Smaller text zooms the page in iOS when the field gets focus. */
@media (max-width: 480px) {
  .ports-input {
    font-size: 16px;
  }
}
</style>
