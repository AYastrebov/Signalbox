<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { TargetKind } from '../../utils/rules'
import { exitLabel } from '../../utils/direct-routes'

// What the target is stands in text, so colour is never the only signal: a group or an exit by its
// kind, shoes' two built-in ones by what they do. Blocked is also hatched.
const props = defineProps<{ target: string; kind: TargetKind }>()
const { t } = useI18n()
const kindLabel = computed(() => (props.kind === 'group' || props.kind === 'exit' ? t(`rules.target.kind.${props.kind}`) : null))
</script>

<template>
  <RouterLink
    v-if="kindLabel"
    :to="{ name: 'proxies', hash: `#proxy-${encodeURIComponent(target)}` }"
    class="chip touch-target"
    :class="kind"
    :title="t('rules.target.showTitle', { target })"
  >
    <span class="kind">{{ kindLabel }}</span>
    <span class="target">{{ target }}</span>
  </RouterLink>
  <span v-else class="chip" :class="kind" :title="target">
    <span class="target">{{ exitLabel(target) }}</span>
  </span>
</template>

<style scoped>
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 2px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-family: var(--font-mono);
  font-size: 0.74rem;
  color: var(--text-primary);
  text-decoration: none;
  white-space: nowrap;
}

a.chip:hover {
  border-color: var(--border-accent);
}

.kind {
  font-family: var(--font-display);
  font-size: 0.65rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-muted);
}

.target {
  overflow: hidden;
  text-overflow: ellipsis;
}

.group {
  border-color: var(--border-accent);
}

.group .target {
  color: var(--accent);
}

.direct .target {
  color: var(--text-secondary);
}

.reject {
  border-color: var(--danger);
  background: repeating-linear-gradient(-45deg, transparent 0 4px, var(--bg-elevated) 4px 8px);
}

.reject .target {
  color: var(--danger);
}
</style>
