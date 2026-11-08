<script setup lang="ts">
// One section's groups (rule groups and rule-set groups, or DNS groups) in render order, labelled by source.
import RoutingRow, { type RoutingAction, type RoutingItem } from './RoutingRow.vue'

defineProps<{ items: RoutingItem[]; label: string; empty: string; selected: string | null; adoptable: boolean; busy: boolean }>()
const emit = defineEmits<{ action: [RoutingAction, RoutingItem] }>()
</script>

<template>
  <p v-if="!items.length" class="routing-empty" data-test="routing-empty">{{ empty }}</p>
  <ul v-else class="routing" :aria-label="label">
    <RoutingRow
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
.routing {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.routing-empty {
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.85rem;
}
</style>
