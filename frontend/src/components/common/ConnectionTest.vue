<script setup lang="ts">
import { shallowRef, computed, watch } from 'vue'
import { testConnection, type ConnectionTestResult } from '../../composables/useApi'

const props = defineProps<{
  url: string
  secret: string
  /** Prefix for element ids, so two forms on one page don't collide. */
  idPrefix?: string
}>()

const testing = shallowRef(false)
const result = shallowRef<ConnectionTestResult | null>(null)
// Bumped per run and on edits, so a slow answer for old input is dropped.
let run = 0

const resultId = computed(() => `${props.idPrefix ?? 'conn'}-test-result`)
const canTest = computed(() => props.url.trim().length > 0 && !testing.value)

watch(
  () => [props.url, props.secret],
  () => {
    run++
    testing.value = false
    result.value = null
  },
)

async function onTest() {
  const id = ++run
  testing.value = true
  result.value = null
  const r = await testConnection(props.url, props.secret)
  if (id !== run) return
  result.value = r
  testing.value = false
}
</script>

<template>
  <div class="conn-test">
    <button
      type="button"
      class="test-btn"
      :disabled="!canTest"
      :aria-describedby="result ? resultId : undefined"
      @click="onTest"
    >
      {{ testing ? 'Testing…' : 'Test connection' }}
    </button>
    <p
      v-if="result"
      :id="resultId"
      class="test-result"
      :class="result.ok ? 'ok' : 'fail'"
      role="status"
    >
      <span class="result-mark" aria-hidden="true">{{ result.ok ? '✓' : '✕' }}</span>
      <span class="result-text">{{ result.message }}</span>
    </p>
  </div>
</template>

<style scoped>
.conn-test {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

.test-btn {
  padding: 8px 14px;
  min-height: 40px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: var(--font-display);
  font-size: 0.82rem;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s, border-color 0.2s;
}

.test-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.test-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.test-result {
  display: flex;
  gap: 8px;
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.test-result.ok {
  color: var(--online);
}

.test-result.fail {
  color: var(--danger);
}

.result-mark {
  font-weight: 700;
  flex-shrink: 0;
}

@media (max-width: 768px) {
  .test-btn {
    min-height: 44px;
  }
}
</style>
