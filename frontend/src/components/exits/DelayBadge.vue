<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DelayState } from '../../utils/delay'
import { formatMs } from '../../utils/format'

// Latency as text plus a shape: colour is never the only signal.
const props = defineProps<{ state: DelayState; testing?: boolean }>()
const { t } = useI18n()

const text = computed(() => {
  if (props.testing) return t('exits.delay.testing')
  switch (props.state.kind) {
    case 'ok':
      return formatMs(props.state.delay)
    case 'timeout':
      return t('exits.delay.timeout')
    case 'failed':
      return t('exits.delay.failed')
    default:
      return t('exits.delay.unprobed')
  }
})
const cls = computed(() => (props.testing ? 'testing' : props.state.kind === 'ok' ? props.state.band : props.state.kind))
const title = computed(() =>
  props.state.kind === 'unprobed'
    ? t('exits.delay.unprobed')
    : props.state.kind === 'ok'
      ? t('exits.delay.okTitle', { ms: formatMs(props.state.delay) })
      : t('exits.delay.lastTitle', { result: text.value }),
)
</script>

<template>
  <span class="delay" :class="cls" :title="title">
    <span class="mark" aria-hidden="true" />
    {{ text }}
  </span>
</template>

<style scoped>
.delay {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--font-mono);
  font-size: 0.74rem;
  white-space: nowrap;
  color: var(--text-muted);
}

.mark {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}

.fast {
  color: var(--online);
}

.medium {
  color: var(--warning);
}

/* Slow: a square; failures: a hollow ring; timeouts: a dash. */
.slow {
  color: var(--danger);
}

.slow .mark {
  border-radius: 1px;
}

.failed {
  color: var(--danger);
}

.failed .mark {
  background: none;
  border: 1.5px solid currentColor;
}

.timeout {
  color: var(--danger);
}

.timeout .mark {
  height: 2px;
  border-radius: 1px;
}

.unprobed .mark {
  background: none;
  border: 1px dashed currentColor;
}

.testing {
  color: var(--text-secondary);
}

.testing .mark {
  animation: pulse-glow 1s ease-in-out infinite;
}

@media (prefers-reduced-motion: reduce) {
  .testing .mark {
    animation: none;
  }
}
</style>
