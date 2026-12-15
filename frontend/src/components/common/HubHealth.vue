<script setup lang="ts">
// Above every page in hub mode: what is wrong with the server itself, for as long as it is
// (lib/hub-health.ts). The region stays in the DOM, so a screen reader hears a line appear.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { fileDrifted, shoesError, shoesTrouble } from '../../lib/hub-health'
import { useSessionStore } from '../../stores/session'

const { t } = useI18n()
const route = useRoute()
const session = useSessionStore()

const onConfig = computed(() => route.name === 'config')
const toConfig = computed(() => !onConfig.value && session.features.includes('config-apply'))

interface Line {
  key: 'down' | 'restarted' | 'drift'
  tone: 'danger' | 'warning'
  link: boolean
}
const lines = computed<Line[]>(() => {
  const out: Line[] = []
  // The Config page has its own banner for this, with the two ways out.
  const drift = fileDrifted.value && !onConfig.value
  const down = shoesTrouble.value === 'down'
  // One way to the Config page is enough: with both, the changed file has to be settled first.
  if (shoesTrouble.value) out.push({ key: shoesTrouble.value, tone: down ? 'danger' : 'warning', link: down && !drift && toConfig.value })
  if (drift) out.push({ key: 'drift', tone: 'warning', link: toConfig.value })
  return out
})
</script>

<template>
  <div class="health" role="status" aria-live="polite">
    <div v-for="line in lines" :key="line.key" class="health-line" :class="`health-line--${line.tone}`" :data-test="`health-${line.key}`">
      <div class="health-text">
        <p class="health-title">
          <span class="health-shape" :class="{ 'health-shape--diamond': line.key === 'drift' }" aria-hidden="true" />
          {{ t(`common.health.${line.key}.title`) }}
        </p>
        <p class="health-hint">{{ t(`common.health.${line.key}.hint`) }}</p>
        <!-- Its timestamp changes with every try: shown, not announced again and again. -->
        <p v-if="line.key === 'down' && shoesError" class="health-error" aria-live="off" data-test="health-error">
          <span class="health-says">{{ t('common.health.says') }}</span> {{ shoesError }}
        </p>
      </div>
      <RouterLink v-if="line.link" class="ui-btn" :to="{ name: 'config' }" :data-test="`health-${line.key}-config`">{{ t('common.health.config') }}</RouterLink>
    </div>
  </div>
</template>

<style scoped>
.health-line {
  --btn-bg: var(--bg-elevated);
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 16px;
  margin-bottom: 16px;
  padding: 12px 16px;
  border: 1px solid var(--warning);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
}

.health-line:last-child {
  margin-bottom: 24px;
}

.health-line--danger {
  border-color: var(--danger);
}

.health-text {
  flex: 1 1 16rem;
  min-width: 0;
}

.health-title,
.health-hint,
.health-error {
  margin: 0;
  font-size: 0.85rem;
  line-height: 1.5;
}

.health-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  color: var(--text-primary);
  font-weight: 500;
}

.health-hint {
  color: var(--text-secondary);
}

/* A square for shoes itself, and the Config page's diamond for the file changed under you. */
.health-shape {
  flex: none;
  width: 8px;
  height: 8px;
  background: var(--warning);
}

.health-line--danger .health-shape {
  background: var(--danger);
}

.health-shape--diamond {
  transform: rotate(45deg);
}

/* One log line, however long shoes made it. */
.health-error {
  display: -webkit-box;
  margin-top: 6px;
  overflow: hidden;
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.78rem;
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 5;
  line-clamp: 5;
}

.health-says {
  color: var(--text-secondary);
  font-family: var(--font-display);
}
</style>
