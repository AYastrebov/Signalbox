<script setup lang="ts">
defineProps<{
  title?: string
}>()
</script>

<template>
  <div class="data-card">
    <div v-if="title" class="card-header">
      <h2 class="card-title">{{ title }}</h2>
      <slot name="header-actions" />
    </div>
    <div class="card-body">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.data-card {
  /* Buttons inside a card sit one tonal step up. */
  --btn-bg: var(--bg-elevated);
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
  animation: fade-in 0.4s ease both;
  box-shadow: var(--shadow-card);
  transition: background 0.3s, border-color 0.3s, box-shadow 0.3s;
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 24px 14px;
  border-bottom: 1px solid var(--border);
}

.card-title {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.card-body {
  padding: 24px;
}
</style>
