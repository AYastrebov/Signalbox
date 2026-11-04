<script setup lang="ts">
import { computed } from 'vue'
import type { Connection } from '../../types/api'
import { routeParts } from '../../utils/connections'
import { useI18n } from 'vue-i18n'

// rule → group… → exit. Shared with the dashboard's route-flow tooltip (spec 17).
const props = defineProps<{ connection: Connection; wrap?: boolean }>()
const { t } = useI18n()

const parts = computed(() => routeParts(props.connection))
const title = computed(() => {
  const p = parts.value
  return [props.connection.rulePayload || p.rule, ...p.groups, p.exit || t('connections.route.unrouted')].join(' → ')
})
</script>

<template>
  <span class="crumbs" :class="{ wrap }" :title="title">
    <span class="crumb rule">{{ parts.rule }}</span>
    <template v-for="g in parts.groups" :key="g">
      <span class="sep" aria-hidden="true">→</span>
      <span class="crumb group">{{ g }}</span>
    </template>
    <span class="sep" aria-hidden="true">→</span>
    <span class="crumb exit">{{ parts.exit || t('connections.route.unrouted') }}</span>
  </span>
</template>

<style scoped>
.crumbs {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
  font-family: var(--font-mono);
  font-size: 0.76rem;
}

.crumbs.wrap {
  flex-wrap: wrap;
  white-space: normal;
  overflow: visible;
}

.crumb {
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.crumb.rule {
  color: var(--text-muted);
  flex-shrink: 2;
  min-width: 4ch;
}

.crumb.group {
  color: var(--text-secondary);
  flex-shrink: 1;
  min-width: 3ch;
}

.wrap .crumb {
  min-width: 0;
}

.crumb.exit {
  color: var(--accent);
  font-weight: 600;
  flex-shrink: 0;
}

.sep {
  color: var(--text-muted);
  flex-shrink: 0;
}
</style>
