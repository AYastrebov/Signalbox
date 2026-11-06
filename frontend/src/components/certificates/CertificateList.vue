<script setup lang="ts">
// One section's entries (certificate sources or PEMs) in render order, labelled by source.
import CertificateRow, { type CertificateAction, type CertificateItem } from './CertificateRow.vue'

defineProps<{ items: CertificateItem[]; label: string; empty: string; selected: string | null; adoptable: boolean; busy: boolean }>()
const emit = defineEmits<{ action: [CertificateAction, CertificateItem] }>()
</script>

<template>
  <p v-if="!items.length" class="certificate-empty" data-test="certificate-empty">{{ empty }}</p>
  <ul v-else class="certificates" :aria-label="label">
    <CertificateRow
      v-for="item in items"
      :key="item.key"
      :item="item"
      :selected="selected === item.key"
      :adoptable="adoptable"
      :busy="busy"
      @action="emit('action', $event, item)"
    />
  </ul>
</template>

<style scoped>
.certificates {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.certificate-empty {
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.85rem;
}
</style>
