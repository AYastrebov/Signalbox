<script setup lang="ts">
// Every listener in render order, labelled by source.
import { useI18n } from 'vue-i18n'
import ListenerRow, { type ListenerAction, type ListenerItem } from './ListenerRow.vue'

defineProps<{ items: ListenerItem[]; selected: string | null; adoptable: boolean; busy: boolean; tunForms?: boolean; shareable?: boolean; clients?: boolean; users?: boolean; narrow?: boolean }>()
const emit = defineEmits<{ action: [ListenerAction, ListenerItem] }>()
const { t } = useI18n()
</script>

<template>
  <p v-if="!items.length" class="listeners-empty" data-test="listeners-empty">{{ t('listeners.empty') }}</p>
  <ul v-else class="listeners" :aria-label="t('listeners.listLabel')">
    <ListenerRow
      v-for="item in items"
      :key="item.key"
      :item="item"
      :selected="selected === item.key"
      :adoptable="adoptable && (item.row.kind === 'server' || (item.row.kind === 'tun' && !!tunForms))"
      :busy="busy"
      :shareable="shareable"
      :clients="clients"
      :users="users"
      :narrow="narrow"
      @action="emit('action', $event, item)"
    />
  </ul>
</template>

<style scoped>
.listeners {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.listeners-empty {
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.85rem;
}
</style>
