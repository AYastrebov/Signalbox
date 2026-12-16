<script setup lang="ts">
// Where a rule sends what it matches: an exit, which leads to its row on Exits, a path of several in
// words, or one of shoes' two built-in ones by what they do. Blocked is also hatched, so colour is
// never the only signal.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { targetKind, targetLabel } from '../../utils/rules'

const props = defineProps<{ target: string }>()
const { t } = useI18n()
const kind = computed(() => targetKind(props.target))
const label = computed(() => targetLabel(props.target))
</script>

<template>
  <RouterLink
    v-if="kind === 'exit'"
    :to="{ name: 'exits', hash: `#proxy-${encodeURIComponent(target)}` }"
    class="chip exit touch-target"
    :title="t('routing.listeners.openTarget', { target })"
    data-test="rule-target"
    >{{ label }}</RouterLink
  >
  <span v-else class="chip" :class="kind" data-test="rule-target">{{ label }}</span>
</template>

<style scoped>
.chip {
  display: inline-block;
  max-width: 100%;
  padding: 2px 8px;
  border: 1px solid var(--border);
  border-radius: 10px;
  font-family: var(--font-mono);
  font-size: 0.74rem;
  color: var(--text-primary);
  text-decoration: none;
  overflow-wrap: anywhere;
}

.exit {
  border-color: var(--border-accent);
  color: var(--accent);
}

.exit:hover {
  text-decoration: underline;
}

.direct {
  color: var(--text-secondary);
}

.reject {
  border-color: var(--danger);
  background: repeating-linear-gradient(-45deg, transparent 0 4px, var(--bg-elevated) 4px 8px);
  color: var(--danger);
}
</style>
