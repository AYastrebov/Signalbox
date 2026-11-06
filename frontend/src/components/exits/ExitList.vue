<script setup lang="ts">
// Every exit in render order, labelled by source.
import { useI18n } from 'vue-i18n'
import type { EntryAction } from '../../composables/useEntriesPage'
import ExitRow, { type ExitItem } from './ExitRow.vue'

defineProps<{ items: ExitItem[]; selected: string | null; adoptable: boolean; busy: boolean }>()
const emit = defineEmits<{ action: [EntryAction, ExitItem] }>()
const { t } = useI18n()
</script>

<template>
  <p v-if="!items.length" class="exits-empty" data-test="exits-empty">{{ t('exits.empty') }}</p>
  <ul v-else class="exits" :aria-label="t('exits.listLabel')">
    <ExitRow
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
.exits {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.exits-empty {
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.85rem;
}
</style>
