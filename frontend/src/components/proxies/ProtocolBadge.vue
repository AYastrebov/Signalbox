<script setup lang="ts">
defineProps<{ type: string }>()
</script>

<template>
  <span class="proto">{{ type }}</span>
</template>

<style scoped>
.proto {
  display: inline-block;
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font-family: var(--font-mono);
  font-size: 0.66rem;
  color: var(--text-secondary);
  white-space: nowrap;
}
</style>
