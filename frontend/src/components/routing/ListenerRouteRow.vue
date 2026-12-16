<script setup lang="ts">
// One listener and where its traffic goes (specs/37-exits-and-routing.md, "Listeners: where their
// traffic goes"): closed, a line; open, its rules in match order, and after them those of each
// target that has rules of its own. Change leads to the listener's form.
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import type { RouteLocationRaw } from 'vue-router'
import { useSettingsStore } from '../../stores/settings'
import { formatRate } from '../../utils/format'
import type { Load } from '../../utils/proxyLoad'
import type { ListenerRoute } from './listener-routes'
import RuleLines from './RuleLines.vue'

const props = defineProps<{
  route: ListenerRoute
  open: boolean
  load: Load | undefined
  hits: ReadonlyMap<string, Load>
  groupLinks: ReadonlyMap<string, RouteLocationRaw | null>
  /** Where it's changed: null for what isn't changed from here. */
  change: RouteLocationRaw | null
}>()
const emit = defineEmits<{ toggle: [] }>()
const { t } = useI18n()
const settings = useSettingsStore()
const id = useId()

const others = computed(() => props.route.parts.length - 1)
const routing = computed(() => [props.route.routing, others.value > 0 ? t('routing.listeners.targets', { n: others.value }, others.value) : ''].filter(Boolean).join(' · '))
</script>

<template>
  <li class="route" :class="{ 'route--off': route.state === 'off' }" data-test="listener-route">
    <div class="route-line">
      <component
        :is="route.parts.length ? 'button' : 'div'"
        :type="route.parts.length ? 'button' : undefined"
        class="route-toggle"
        :aria-expanded="route.parts.length ? open : undefined"
        :aria-controls="open ? id : undefined"
        data-test="route-toggle"
        @click="route.parts.length && emit('toggle')"
      >
        <svg v-if="route.parts.length" class="route-arrow" :class="{ 'route-arrow--open': open }" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M4.5 2.5L8 6l-3.5 3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span class="route-name">{{ route.label }}</span>
        {{ ' ' }}
        <span class="route-way" data-test="route-way">{{ routing }}</span>
      </component>
      <span class="route-now" data-test="route-now">
        <span v-if="route.state === 'off'" class="route-chip"><span class="off-shape" aria-hidden="true" />{{ t('listeners.disabled') }}</span>
        <RouterLink v-else-if="load && route.inbound" :to="{ name: 'connections', query: { inbound: route.inbound } }" class="route-load touch-target" :title="t('routing.listeners.connections', { name: route.label })">{{
          t('exits.live.open', { rate: formatRate(load.rate, settings.byteUnits), n: load.count }, load.count)
        }}</RouterLink>
        <template v-else-if="route.state === 'running'">{{ t('exits.live.idle') }}</template>
        <template v-else-if="route.state === 'stopped'">{{ t('routing.listeners.notRunning') }}</template>
      </span>
      <RouterLink v-if="change" :to="change" class="ui-btn ui-btn--small route-change" :aria-label="t('routing.listeners.changeLabel', { name: route.label })" data-test="route-change">{{ t('routing.listeners.change') }}</RouterLink>
    </div>
    <div v-if="open" :id="id" class="route-rules" data-test="route-rules">
      <p v-if="route.disagrees" class="route-note" data-test="route-disagrees">{{ t('routing.listeners.disagrees') }}</p>
      <template v-for="p in route.parts" :key="p.scope">
        <h3 v-if="p.name" class="route-part" data-test="route-part">{{ t('routing.listeners.for', { name: p.name }) }}</h3>
        <RuleLines :runs="p.runs" :label="p.name ? t('routing.listeners.for', { name: p.name }) : t('routing.listeners.rulesOf', { name: route.label })" :hits="route.state === 'running' ? hits : null" :group-links="groupLinks" />
      </template>
    </div>
  </li>
</template>

<style scoped>
.route {
  min-width: 0;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border);
}

.route:last-child {
  border-bottom: none;
}

.route-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 16px;
  min-width: 0;
}

.route-toggle {
  display: grid;
  flex: 1 1 100%;
  grid-template-columns: 12px minmax(0, 1fr);
  align-items: center;
  gap: 2px 10px;
  min-width: 0;
  min-height: 36px;
  padding: 4px 0;
  border: none;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
}

button.route-toggle {
  cursor: pointer;
}

button.route-toggle:hover .route-name {
  color: var(--accent);
}

.route-arrow {
  color: var(--text-muted);
  transition: transform 0.15s ease;
}

.route-arrow--open {
  transform: rotate(90deg);
}

.route-name {
  grid-column: 2;
  font-family: var(--font-mono);
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.route-way {
  grid-column: 2;
  font-size: 0.8rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.route--off .route-name,
.route--off .route-way {
  color: var(--text-muted);
}

.route-now {
  flex: 1 1 0;
  min-width: 0;
  padding-left: 22px;
  font-family: var(--font-mono);
  font-size: 0.74rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
}

.route-load {
  color: var(--text-secondary);
  text-decoration: none;
}

.route-load:hover {
  color: var(--accent);
  text-decoration: underline;
}

.route-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-family: var(--font-display);
  font-size: 0.7rem;
  color: var(--text-secondary);
}

.off-shape {
  width: 8px;
  height: 8px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
}

.route-rules {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 6px 0 8px;
}

.route-part {
  margin: 8px 0 0 22px;
  font-size: 0.82rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.route-note {
  max-width: 70ch;
  margin: 0 0 0 22px;
  font-size: 0.78rem;
  line-height: 1.45;
  color: var(--text-secondary);
}

@container routes (min-width: 40rem) {
  .route-toggle {
    flex: 1 1 0;
    grid-template-columns: 12px minmax(8rem, 14rem) minmax(0, 1fr);
  }

  .route-way {
    grid-column: 3;
  }

  .route-now {
    flex: 0 0 11rem;
    padding-left: 0;
  }

  .route-change {
    min-width: 5.5rem;
  }
}

@media (max-width: 768px), (pointer: coarse) {
  .route-toggle {
    min-height: 44px;
  }
}

@media (max-width: 480px) {
  .route {
    padding: 8px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .route-arrow {
    transition: none;
  }
}
</style>
