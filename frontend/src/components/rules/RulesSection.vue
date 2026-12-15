<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { Proxy, Rule } from '../../types/api'
import type { Load } from '../../utils/proxyLoad'
import { ruleCriteria, targetKind } from '../../utils/rules'
import { useSettingsStore } from '../../stores/settings'
import { formatRate } from '../../utils/format'
import RuleTargetChip from './RuleTargetChip.vue'

defineProps<{
  inbound: string
  rules: Rule[]
  proxies: Record<string, Proxy> | null
  hits: Map<string, Load>
}>()
const settings = useSettingsStore()
const { t } = useI18n()
</script>

<template>
  <section class="rules-section" :aria-labelledby="`rules-${inbound}`">
    <h2 :id="`rules-${inbound}`" class="title">
      <RouterLink :to="{ name: 'connections', query: { inbound } }" class="title-link touch-target" :title="t('rules.section.connectionsTitle', { inbound })">{{ inbound }}</RouterLink>
      <span class="count">{{ t('rules.section.count', { n: rules.length }, rules.length) }}</span>
    </h2>
    <table class="table">
      <thead>
        <tr>
          <th scope="col" class="c-idx">#</th>
          <th scope="col">{{ t('rules.section.criteria') }}</th>
          <th scope="col">{{ t('rules.section.target') }}</th>
          <th scope="col" class="c-hits">{{ t('rules.section.now') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in rules" :key="r.index">
          <td class="c-idx mono">{{ r.index }}</td>
          <td class="c-criteria">
            <span class="criteria mono" :title="r.payload">{{ ruleCriteria(r) }}</span>
            <span v-if="r.shoes?.scope && r.shoes.scope !== 'root'" class="tag">{{ t('rules.section.scope', { scope: r.shoes.scope }) }}</span>
            <span v-if="r.shoes?.inherited" class="tag">{{ t('rules.section.inherited') }}</span>
          </td>
          <td class="c-target"><RuleTargetChip :target="r.proxy" :kind="targetKind(r.proxy, proxies)" /></td>
          <td class="c-hits mono">
            <template v-if="hits.get(r.payload)">
              <span class="hit-count"><span class="live-dot" aria-hidden="true" />{{ t('rules.section.open', { n: hits.get(r.payload)!.count }, hits.get(r.payload)!.count) }}</span>
              {{ ' ' }}<span class="rate">· {{ formatRate(hits.get(r.payload)!.rate, settings.byteUnits) }}</span>
            </template>
            <span v-else class="none">—</span>
          </td>
        </tr>
      </tbody>
    </table>
  </section>
</template>

<style scoped>
.rules-section {
  margin-bottom: 20px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}

.title {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin: 0;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border);
  font-family: var(--font-mono);
  font-size: 0.92rem;
}

.title-link {
  color: var(--text-primary);
  text-decoration: none;
}

.title-link:hover {
  color: var(--accent);
  text-decoration: underline;
}

.count {
  font-family: var(--font-display);
  font-size: 0.72rem;
  font-weight: 400;
  color: var(--text-muted);
}

.table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.8rem;
  /* Same column positions in every section. */
  table-layout: fixed;
}

th:nth-child(1) {
  width: 6ch;
}

th:nth-child(3) {
  width: 28%;
}

th:nth-child(4) {
  width: 22%;
}

th {
  padding: 8px 18px;
  text-align: left;
  font-family: var(--font-mono);
  font-size: 0.66rem;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted);
  background: var(--bg-elevated);
}

td {
  padding: 8px 18px;
  border-top: 1px solid var(--border);
  vertical-align: middle;
}

.mono {
  font-family: var(--font-mono);
}

.c-idx {
  width: 3ch;
  color: var(--text-muted);
}

.criteria {
  overflow-wrap: anywhere;
  color: var(--text-primary);
}

.tag {
  margin-left: 8px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font-size: 0.66rem;
  color: var(--text-muted);
  white-space: nowrap;
}

.c-hits {
  text-align: right;
  /* Count and rate each stay whole; when both don't fit (Russian runs
     longer), the rate drops under the count instead of clipping. */
  white-space: normal;
  font-size: 0.74rem;
  color: var(--accent);
}

th.c-hits {
  text-align: right;
}

/* Live hits are marked next to the data they describe, not with a row stripe. */
.live-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-right: 6px;
  border-radius: 50%;
  background: currentColor;
  vertical-align: 0.1em;
}

.hit-count,
.rate {
  white-space: nowrap;
}

.rate {
  color: var(--text-secondary);
}

.none {
  color: var(--text-muted);
}

@media (max-width: 600px) {
  .table thead {
    display: none;
  }

  .table,
  .table tbody,
  .table tr,
  .table td {
    display: block;
  }

  .table tr {
    position: relative;
    padding: 10px 14px 10px 44px;
    border-top: 1px solid var(--border);
  }

  .table td {
    padding: 2px 0;
    border: none;
  }

  .c-idx {
    position: absolute;
    left: 14px;
    top: 12px;
  }

  .c-hits {
    text-align: left;
  }
}
</style>
