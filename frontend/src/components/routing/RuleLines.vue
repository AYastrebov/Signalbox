<script setup lang="ts">
// Rules in the order they match: the number, the condition in words, where it sends the traffic, and
// what goes by it now. Each run of rules from one group stands under the group's name.
import { useI18n } from 'vue-i18n'
import type { RouteLocationRaw } from 'vue-router'
import { useSettingsStore } from '../../stores/settings'
import { formatRate } from '../../utils/format'
import { sumLoads, type Load } from '../../utils/proxyLoad'
import type { RouteRule, RouteRun } from './listener-routes'
import RuleTargetChip from './RuleTargetChip.vue'

const props = defineProps<{
  runs: RouteRun[]
  label: string
  /** The load of each payload; null where it can't be told, and then nothing is said of it. */
  hits: ReadonlyMap<string, Load> | null
  /** Where each group is changed. */
  groupLinks?: ReadonlyMap<string, RouteLocationRaw | null>
}>()
const { t } = useI18n()
const settings = useSettingsStore()
const loadOf = (r: RouteRule) => sumLoads(r.payloads.map((p) => props.hits?.get(p)))
</script>

<template>
  <div class="runs" role="group" :aria-label="label" data-test="rule-lines">
    <div v-for="(run, i) in runs" :key="i" :class="{ 'run--group': run.group }" data-test="rule-run">
      <p v-if="run.group" class="run-group" data-test="rule-group-name">
        <i18n-t keypath="routing.listeners.fromGroup" scope="global">
          <template #name>
            <RouterLink v-if="groupLinks?.get(run.group)" :to="groupLinks.get(run.group)!" class="run-link touch-target">{{ run.group }}</RouterLink>
            <span v-else class="run-name">{{ run.group }}</span>
          </template>
        </i18n-t>
      </p>
      <!-- Safari drops a list's role with its bullets. -->
      <ol class="rules" role="list">
        <li v-for="r in run.rules" :key="r.n" class="rule" data-test="rule-line">
          <span class="rule-n">{{ r.n }}</span>
          <span class="rule-text" :title="r.raw">{{ r.text }}</span>
          <span class="rule-to"><span class="rule-arrow" aria-hidden="true">→</span><RuleTargetChip :target="r.target" /></span>
          <span v-if="hits" class="rule-hits" data-test="rule-hits">
            <template v-for="load in [loadOf(r)]" :key="0">
              <span v-if="load" class="rule-hit">{{ t('exits.live.open', { rate: formatRate(load.rate, settings.byteUnits), n: load.count }, load.count) }}</span>
              <span v-else class="rule-idle">{{ t('exits.live.idle') }}</span>
            </template>
          </span>
        </li>
      </ol>
    </div>
  </div>
</template>

<style scoped>
.runs {
  container: rules / inline-size;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.run-group {
  margin: 4px 0 2px;
  font-size: 0.76rem;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.run-link,
.run-name {
  font-family: var(--font-mono);
  color: var(--text-secondary);
}

.run-link {
  color: var(--accent);
  text-decoration: none;
}

.run-link:hover {
  text-decoration: underline;
}

.rules {
  margin: 0;
  padding: 0;
  list-style: none;
}

.run--group .rules {
  border-left: 1px solid var(--border-accent);
}

/* The condition on the first line, where it leads and what goes by it under it. */
.rule {
  display: grid;
  grid-template-columns: 2.25rem minmax(0, auto) minmax(0, 1fr);
  align-items: center;
  gap: 4px 10px;
  padding: 7px 0;
  font-size: 0.8rem;
}

.rule + .rule {
  border-top: 1px solid var(--border);
}

.rule-n {
  justify-self: end;
  font-family: var(--font-mono);
  font-size: 0.74rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
}

.rule-text {
  grid-column: 2 / -1;
  font-family: var(--font-mono);
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.rule-to {
  grid-column: 2;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.rule-arrow {
  color: var(--text-muted);
}

.rule-hits {
  font-family: var(--font-mono);
  font-size: 0.74rem;
  font-variant-numeric: tabular-nums;
}

.rule-hit {
  color: var(--text-secondary);
}

.rule-idle {
  color: var(--text-muted);
}

@container rules (min-width: 40rem) {
  .rule {
    grid-template-columns: 2.25rem minmax(0, 1fr) 14rem 11rem;
    padding: 6px 0;
  }

  .rule-text {
    grid-column: 2;
  }

  .rule-to {
    grid-column: 3;
  }

  .rule-hits {
    grid-column: 4;
  }
}

/* Two chips under each other keep their whole taps. */
@media (max-width: 768px), (pointer: coarse) {
  .rule {
    min-height: 44px;
  }
}
</style>
