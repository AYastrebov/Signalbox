<script setup lang="ts">
// Until when a certificate is valid, and what became of its last renewal (spec 36). The shape
// and the words carry the state; the colour only repeats it.
import { computed } from 'vue'
import type { Certificate } from '../../types/hub'
import { validity } from './validity'

const props = defineProps<{ certificate: Certificate }>()
const v = computed(() => validity(props.certificate))
// A Russian date ends in a full stop of its own («2027 г.»).
const line = computed(() => (v.value.next ? `${v.value.text.replace(/\.$/, '')}. ${v.value.next}` : v.value.text))
</script>

<template>
  <div class="validity" :data-state="certificate.state" data-test="certificate-validity">
    <p class="validity-line" :class="`validity-line--${v.tone}`">
      <span class="validity-shape" :class="`validity-shape--${v.tone}`" aria-hidden="true" />
      <span>{{ line }}</span>
    </p>
    <p v-if="v.failure" class="validity-failure" data-test="certificate-failure">
      {{ v.failure.text }} <span class="validity-says">{{ v.failure.reason }}</span>
    </p>
    <p v-if="v.about" class="validity-about">{{ v.about }}</p>
  </div>
</template>

<style scoped>
.validity {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.validity-line,
.validity-failure,
.validity-about {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.45;
  color: var(--text-secondary);
}

.validity-line {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.validity-line--warning,
.validity-line--danger,
.validity-failure {
  color: var(--text-primary);
}

.validity-shape {
  flex: none;
  width: 8px;
  height: 8px;
  border: 1.5px solid var(--text-secondary);
  border-radius: 50%;
}

.validity-shape--warning {
  border-color: var(--warning);
  background: var(--warning);
}

.validity-shape--danger {
  border-color: var(--danger);
  border-radius: 0;
  background: var(--danger);
}

.validity-says {
  font-family: var(--font-mono);
  font-size: 0.76rem;
}
</style>
