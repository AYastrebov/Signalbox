<script setup lang="ts">
// One member of an exit: what it is, whether it answers and what goes through it now. A selector's
// members are its switch. A member that is an exit itself links to its own row.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DelaySample } from '../../types/api'
import { useSettingsStore } from '../../stores/settings'
import type { DelayState } from '../../utils/delay'
import { exitLabel } from '../../utils/direct-routes'
import { formatRate } from '../../utils/format'
import type { Load } from '../../utils/proxyLoad'
import DelayBadge from './DelayBadge.vue'
import DelaySparkline from './DelaySparkline.vue'
import type { ExitMember } from './exit-rows'

const props = defineProps<{
  member: ExitMember
  /** What the exit it names is, for one that is an exit itself. */
  about: string
  /** shoes runs it, so it can be tested and picked. */
  live: boolean
  /** The group's current choice (Selector `now`, URL-test incumbent). */
  current: boolean
  /** Selector members can be picked; URL-test and round-robin ones can't. */
  selectable: boolean
  load: Load | undefined
  /** This member's share of the group's live traffic, 0–1. */
  share: number
  delay: { state: DelayState; history: DelaySample[] }
  testing: boolean
  /** A second marker: the URL-test group's UDP incumbent. */
  tag?: string
  /** A switch for this group is in flight: picking waits until it settles. */
  busy?: boolean
}>()
const emit = defineEmits<{ select: []; test: [] }>()
const { t } = useI18n()
const settings = useSettingsStore()

const hops = computed(() => props.member.hops.join(' → '))
/** Its name, else what it is: shoes' own `client-5-2` says nothing. */
const label = computed(() => {
  const m = props.member
  return m.name !== null ? exitLabel(m.name) : hops.value || m.what || m.address
})
/** What the label doesn't say yet. */
const detail = computed(() => {
  const m = props.member
  if (m.exit) return props.about
  return [m.name !== null ? hops.value : '', m.name !== null ? m.what : '', m.address].filter((x) => x && x !== label.value).join(' · ')
})
/** Two unnamed servers of one protocol differ by address: a control's name says both. */
const spoken = computed(() => (props.member.name !== null ? label.value : [label.value, detail.value].filter(Boolean).join(', ')))
</script>

<template>
  <li class="member" :class="{ 'member--current': current }" data-test="exit-member">
    <component
      :is="selectable ? 'button' : 'div'"
      class="pick"
      :type="selectable ? 'button' : undefined"
      :aria-pressed="selectable ? current : undefined"
      :aria-label="selectable ? t(current ? 'exits.member.useCurrent' : 'exits.member.use', { name: spoken }) : undefined"
      :disabled="selectable && busy ? true : undefined"
      data-test="member-pick"
      @click="selectable && !current && !busy && emit('select')"
    >
      <span class="mark" aria-hidden="true">{{ current ? '●' : selectable ? '○' : '' }}</span>
      <span class="name" :title="label">{{ label }}</span>
      <span v-if="current" class="now">{{ selectable ? t('exits.member.selected') : t('exits.member.active') }}</span>
      <span v-if="tag" class="now now--tag">{{ tag }}</span>
    </component>
    <span class="detail">
      <RouterLink v-if="member.exit" :to="{ hash: `#proxy-${encodeURIComponent(member.exit)}` }" class="detail-link touch-target" :aria-label="t('exits.member.exit', { name: member.exit })" data-test="member-exit">{{ detail || member.exit }}</RouterLink>
      <template v-else-if="detail"><span v-if="member.hops.length" class="sr-only">{{ `${t('exits.member.hops')} ` }}</span><span data-test="member-detail">{{ detail }}</span></template>
    </span>
    <span v-if="live" class="stats">
      <span class="latency">
        <DelayBadge :state="delay.state" :testing="testing" />
        <DelaySparkline v-if="delay.history.length > 1" :history="delay.history" />
      </span>
      <span v-if="load" class="share" :title="t('exits.member.openTitle', { n: load.count }, load.count)">
        <span class="bar" aria-hidden="true"><span class="fill" :style="{ width: `${Math.round(share * 100)}%` }" /></span>
        <span class="rate">{{ formatRate(load.rate, settings.byteUnits) }} · {{ load.count }}</span>
      </span>
    </span>
    <button v-if="live" type="button" class="ui-btn ui-btn--small test" :disabled="testing" :aria-label="t('exits.testLabel', { name: spoken })" data-test="member-test" @click="emit('test')">
      {{ t('exits.test') }}
    </button>
  </li>
</template>

<style scoped>
/* Narrow first: who and Test, what it is, then latency and traffic. One line where the list has
   the room (ExitList is the container). */
.member {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-areas: 'pick test' 'detail test' 'stats stats';
  align-items: center;
  gap: 2px 12px;
  padding: 6px 0;
  border-top: 1px solid var(--border);
  scroll-margin-top: 90px;
}

.pick {
  grid-area: pick;
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
  min-width: 0;
  padding: 0 8px 0 20px;
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.8rem;
  text-align: left;
}

button.pick {
  min-height: 32px;
  cursor: pointer;
}

button.pick:hover:not(:disabled) {
  background: var(--bg-hover);
}

button.pick:disabled {
  cursor: wait;
  opacity: 0.7;
}

.member--current .pick {
  color: var(--accent);
  font-weight: 600;
}

.mark {
  position: absolute;
  left: 0;
  width: 12px;
  font-size: 0.7rem;
  text-align: center;
}

.name {
  min-width: 0;
  overflow-wrap: anywhere;
}

.now {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--accent-glow);
  font-family: var(--font-display);
  font-size: 0.66rem;
  font-weight: 500;
  color: var(--accent);
}

.now--tag {
  background: var(--bg-elevated);
  color: var(--text-secondary);
}

.detail {
  grid-area: detail;
  min-width: 0;
  padding-left: 20px;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.detail:empty {
  display: none;
}

.detail-link {
  color: var(--text-secondary);
  text-decoration: underline;
  text-decoration-color: var(--border-accent);
  text-underline-offset: 3px;
}

.detail-link:hover {
  color: var(--accent);
}

.stats {
  grid-area: stats;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-left: 20px;
}

.latency {
  grid-area: latency;
  display: flex;
  align-items: center;
  gap: 10px;
}

.share {
  grid-area: share;
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 110px;
}

.bar {
  height: 3px;
  border-radius: 2px;
  background: var(--border);
  overflow: hidden;
}

.fill {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.6s ease;
}

.rate {
  font-family: var(--font-mono);
  font-size: 0.68rem;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.test {
  grid-area: test;
  justify-self: end;
}

/* A running test waits rather than refusing. */
.test:disabled {
  cursor: wait;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

@container exits (min-width: 44rem) {
  .member {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr) 9rem 8rem auto;
    grid-template-areas: 'pick detail latency share test';
    padding: 2px 0;
  }

  .detail {
    padding-left: 0;
  }

  .stats {
    display: contents;
  }

  .share {
    width: auto;
  }
}

@media (prefers-reduced-motion: reduce) {
  .fill {
    transition: none;
  }
}

@media (max-width: 768px), (pointer: coarse) {
  button.pick {
    min-height: 44px;
  }
}
</style>
