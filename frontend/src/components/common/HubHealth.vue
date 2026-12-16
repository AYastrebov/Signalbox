<script setup lang="ts">
// Above every page in hub mode: what is wrong with the server itself, for as long as it is
// (lib/hub-health.ts). The region stays in the DOM, so a screen reader hears a line appear.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { certificateTrouble, dismissStop, fileDrifted, hubUnreachable, lastStop, shoesError, shoesTrouble } from '../../lib/hub-health'
import { useSessionStore } from '../../stores/session'
import { formatMoment } from '../../utils/format'
import { daysUntil } from '../certificates/validity'

const { t } = useI18n()
const route = useRoute()
const session = useSessionStore()

const onConfig = computed(() => route.name === 'config')
const toConfig = computed(() => !onConfig.value && session.features.includes('config-apply'))

interface Line {
  key: 'away' | 'down' | 'restarted' | 'stopped' | 'drift' | 'certificate'
  tone: 'danger' | 'warning'
  link: boolean
  /** Where the link goes, when that isn't Config. */
  to?: 'certificates' | 'logs'
  title: string
  hint: string
}
const OPEN = { config: 'common.health.config', certificates: 'common.health.certificate.open', logs: 'common.health.logs' } as const
const lines = computed<Line[]>(() => {
  // Nothing else is known while the hub doesn't answer.
  if (hubUnreachable.value) return [said('away', 'danger', false)]
  const out: Line[] = []
  // The Config page has its own banner for this, with the two ways out.
  const drift = fileDrifted.value && !onConfig.value
  const down = shoesTrouble.value === 'down'
  // One way to the Config page is enough: with both, the changed file has to be settled first.
  if (shoesTrouble.value) out.push(said(shoesTrouble.value, down ? 'danger' : 'warning', down && !drift && toConfig.value))
  if (certificate.value?.tone === 'danger') out.push(certificate.value)
  if (stopped.value) out.push(stopped.value)
  if (drift) out.push(said('drift', 'warning', toConfig.value))
  if (certificate.value?.tone === 'warning') out.push(certificate.value)
  return out
})

function said(key: 'away' | 'down' | 'restarted' | 'drift', tone: Line['tone'], link: boolean): Line {
  return { key, tone, link, title: t(`common.health.${key}.title`), hint: t(`common.health.${key}.hint`) }
}

/** The last stop nobody asked for, for a day (spec 36). */
const stopped = computed<Line | null>(() => {
  const s = lastStop.value
  if (!s) return null
  const why = s.signal === 9 ? 'killed' : s.signal ? 'signal' : s.code ? 'code' : 'clean'
  return {
    key: 'stopped',
    tone: 'warning',
    link: route.name !== 'logs' && session.features.includes('recent-logs'),
    to: 'logs',
    title: t('common.health.stopped.title', { n: s.last_day, when: formatMoment(s.at) }, s.last_day),
    hint: `${t(`common.health.stopped.${why}`, { code: s.code, signal: s.signal })} ${t('common.health.stopped.dropped')}`,
  }
})

/** Its button goes with the line, so focus moves to the page's heading. */
function dismiss() {
  dismissStop()
  const heading = document.querySelector<HTMLElement>('.page-title')
  if (!heading) return
  heading.tabIndex = -1
  heading.focus()
}

/** The worst certificate, with how many more there are (spec 36). */
const certificate = computed<Line | null>(() => {
  const c = certificateTrouble.value
  if (!c) return null
  const expired = c.state === 'expired'
  const name = c.name ?? t('common.health.certificate.unnamed')
  const n = daysUntil(c.not_after ?? 0)
  const how = c.kind === 'acme' ? 'acme' : c.kind === 'files' || c.kind === 'path' ? 'files' : 'other'
  const title = expired ? t('common.health.certificate.expired.title', { name }) : n ? t('common.health.certificate.soon.title', { name, n }, n) : t('common.health.certificate.soon.today', { name })
  const hint = t(`common.health.certificate.${expired ? 'expired' : 'soon'}.${how}`)
  const others = c.others > 0 ? ` ${t('common.health.certificate.others', { n: c.others }, c.others)}` : ''
  return {
    key: 'certificate',
    tone: expired ? 'danger' : 'warning',
    link: route.name !== 'certificates' && session.features.includes('forms-certificates'),
    to: 'certificates',
    title,
    hint: hint + others,
  }
})
</script>

<template>
  <div class="health" role="status" aria-live="polite">
    <div v-for="line in lines" :key="line.key" class="health-line" :class="`health-line--${line.tone}`" :data-test="`health-${line.key}`">
      <div class="health-text">
        <p class="health-title">
          <span class="health-shape" :class="{ 'health-shape--diamond': line.key === 'drift', 'health-shape--circle': line.key === 'certificate' }" aria-hidden="true" />
          {{ line.title }}
        </p>
        <p class="health-hint">{{ line.hint }}</p>
        <!-- Its timestamp changes with every try: shown, not announced again and again. -->
        <p v-if="line.key === 'down' && shoesError" class="health-error" aria-live="off" data-test="health-error">
          <span class="health-says">{{ t('common.health.says') }}</span> {{ shoesError }}
        </p>
        <p v-if="line.key === 'stopped' && lastStop?.message" class="health-error" data-test="health-stopped-message">
          <span class="health-says">{{ t('common.health.says') }}</span> {{ lastStop.message }}
        </p>
        <p v-if="line.key === 'certificate' && certificateTrouble?.reason" class="health-error" aria-live="off" data-test="health-certificate-reason">
          <span class="health-says">{{ t('common.health.certificate.says') }}</span> {{ certificateTrouble.reason }}
        </p>
      </div>
      <RouterLink v-if="line.link" class="ui-btn" :to="{ name: line.to ?? 'config' }" :data-test="`health-${line.key}-${line.to ?? 'config'}`">{{ t(OPEN[line.to ?? 'config']) }}</RouterLink>
      <button v-if="line.key === 'stopped'" type="button" class="ui-btn ui-btn--ghost" data-test="health-dismiss" @click="dismiss">{{ t('common.health.dismiss') }}</button>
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

/* A square for shoes itself, the Config page's diamond for the file changed under you, and a
   disc for a certificate. */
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

.health-shape--circle {
  border-radius: 50%;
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
