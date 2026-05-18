<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  online: boolean
  label?: string
}>()

const statusClass = computed(() => (props.online ? 'status-online' : 'status-offline'))
const statusText = computed(() => props.label ?? (props.online ? 'Online' : 'Offline'))
</script>

<template>
  <span class="status-badge" :class="statusClass">
    <span class="status-dot" />
    <span class="status-text">{{ statusText }}</span>
  </span>
</template>

<style scoped>
.status-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px 3px 8px;
  border-radius: 20px;
  font-family: var(--font-mono);
  font-size: 0.7rem;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.status-online {
  background: rgba(0, 212, 170, 0.1);
  color: var(--online);
  border: 1px solid rgba(0, 212, 170, 0.2);
}

.status-offline {
  background: rgba(74, 85, 104, 0.15);
  color: var(--text-muted);
  border: 1px solid rgba(74, 85, 104, 0.2);
}

.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.status-online .status-dot {
  background: var(--online);
  box-shadow: 0 0 6px var(--accent-glow-strong);
  animation: pulse-glow 2s ease-in-out infinite;
}

.status-offline .status-dot {
  background: var(--text-muted);
}
</style>
