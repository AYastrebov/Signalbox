<script setup lang="ts">
import { computed } from 'vue'
import type { Connection } from '../../types/api'
import { routeParts } from '../../utils/connections'
import { exitLabel } from '../../utils/direct-routes'
import { useI18n } from 'vue-i18n'

// rule → group… → exit, or `stacked`: the way out over the rule that chose it, for a narrow column.
const props = defineProps<{ connection: Connection; wrap?: boolean; stacked?: boolean }>()
const { t } = useI18n()

const parts = computed(() => routeParts(props.connection))
const exit = computed(() => (parts.value.exit ? exitLabel(parts.value.exit) : t('connections.route.unrouted')))
const title = computed(() => [parts.value.rule, ...parts.value.groups, exit.value].join(' → '))
</script>

<template>
  <span v-if="stacked" class="stacked" :title="title">
    <span class="crumbs">
      <template v-for="g in parts.groups" :key="g">
        <span class="crumb group">{{ g }}</span>
        <span class="sep" aria-hidden="true">→</span>
      </template>
      <span class="crumb exit">{{ exit }}</span>
    </span>
    <span class="crumb rule" data-test="rule">{{ parts.rule }}</span>
  </span>
  <span v-else class="crumbs" :class="{ wrap }" :title="title">
    <span class="crumb rule">{{ parts.rule }}</span>
    <template v-for="g in parts.groups" :key="g">
      <span class="sep" aria-hidden="true">→</span>
      <span class="crumb group">{{ g }}</span>
    </template>
    <span class="sep" aria-hidden="true">→</span>
    <span class="crumb exit">{{ exit }}</span>
  </span>
</template>

<style scoped>
.crumbs {
  /* As wide as its line: the exit's share below is of that, not of the crumbs' own text. */
  display: flex;
  align-items: baseline;
  gap: 6px;
  width: 100%;
  min-width: 0;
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

.stacked {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.stacked .rule {
  font-family: var(--font-mono);
  font-size: 0.7rem;
}

.crumb {
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.crumb.rule {
  color: var(--text-muted);
  flex-shrink: 2;
  min-width: 3ch;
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
  /* An exit can be an address: it gives way last, and never takes the whole line. */
  flex-shrink: 0;
  max-width: 60%;
}

.crumb.exit:only-child,
.wrap .crumb.exit {
  max-width: 100%;
}

.sep {
  color: var(--text-muted);
  flex-shrink: 0;
}
</style>
