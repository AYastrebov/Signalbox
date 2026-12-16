<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { LogEntry } from '../../types/api'
import { formatLogTime, isClientClose, linkify } from '../../utils/logs'
import type { DateFormat } from '../../stores/settings'

const props = defineProps<{ entry: LogEntry; wrap: boolean; dateFormat: DateFormat }>()

const { t } = useI18n()
const segments = computed(() => linkify(props.entry.message))
const clientClose = computed(() => isClientClose(props.entry))
// Log-format level tags, as shoes prints them; not translated.
const LABEL = { error: 'ERROR', warning: 'WARN', info: 'INFO', debug: 'DEBUG', trace: 'TRACE' } as const
</script>

<template>
  <div v-if="entry.mark" class="row mark" data-test="log-started">
    <time class="time" :datetime="entry.time" :title="entry.time">{{ formatLogTime(entry.time, dateFormat) }}</time>
    <span class="mark-text">{{ t('logs.row.started') }}</span>
  </div>
  <div v-else class="row" :class="[entry.level, { wrap, 'client-close': clientClose }]">
    <time class="time" :datetime="entry.time" :title="entry.time">{{ formatLogTime(entry.time, dateFormat) }}</time>
    <span class="level">{{ entry.level ? LABEL[entry.level] : '' }}</span>
    <span class="message" :title="wrap ? undefined : entry.message"
      ><span v-if="clientClose" class="tag">{{ t('logs.row.clientClose') }}</span
      ><template v-for="(s, i) in segments" :key="i"
        ><RouterLink v-if="s.q" :to="{ name: 'connections', query: { q: s.q } }" class="addr touch-target" :title="t('logs.row.addrTitle', { q: s.q })">{{ s.text }}</RouterLink
        ><template v-else>{{ s.text }}</template></template
      ></span>
  </div>
</template>

<style scoped>
.row {
  display: grid;
  grid-template-columns: 12ch 5ch minmax(0, 1fr);
  gap: 12px;
  align-items: baseline;
  height: 100%;
  padding: 0 16px;
  font-family: var(--font-mono);
  font-size: 0.76rem;
  line-height: 28px;
  color: var(--text-primary);
  border-bottom: 1px solid var(--border);
}

.row.wrap {
  height: auto;
  padding-top: 4px;
  padding-bottom: 4px;
  line-height: 1.55;
}

.time {
  color: var(--text-muted);
  white-space: nowrap;
}

/* Where shoes started: the panel's words, not a line of the log. */
.row.mark {
  grid-template-columns: 12ch minmax(0, 1fr);
  background: var(--bg-elevated);
}

.mark-text {
  color: var(--text-secondary);
  font-family: var(--font-display);
  font-weight: 500;
}

/* Text first, colour second: the label carries the level on its own. */
.level {
  font-size: 0.68rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-secondary);
}

.error .level {
  color: var(--danger);
}

.warning .level {
  color: var(--warning);
}

.info .level {
  color: var(--accent);
}

.debug .level,
.trace .level {
  color: var(--text-muted);
}

.message {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wrap .message {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.error .message {
  color: var(--danger);
}

/* A client hanging up: shoes says error, the tag says why it's routine. */
.client-close .level,
.client-close .message {
  color: var(--text-secondary);
}

.tag {
  margin-right: 8px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font-family: var(--font-display);
  font-size: 0.68rem;
  color: var(--text-secondary);
}

.addr {
  color: inherit;
  text-decoration: underline;
  text-decoration-color: var(--border-accent);
  text-underline-offset: 2px;
}

.addr:hover {
  color: var(--accent);
  text-decoration-color: currentColor;
}

.addr:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
  border-radius: 2px;
}

/* Phones: time and level above, the message on its own line. */
@media (max-width: 600px) {
  .row {
    grid-template-columns: auto 1fr;
    gap: 0 10px;
    padding: 6px 14px;
    line-height: 1.5;
    height: auto;
  }

  .row.mark {
    grid-template-columns: auto 1fr;
  }

  .message {
    grid-column: 1 / -1;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
}
</style>
