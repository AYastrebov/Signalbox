<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{ text: string }>()

const { t } = useI18n()

// The hub sends the controller secret as this mask (ConfigView.main_yaml).
const MASK = '••••••'

const lines = computed(() =>
  props.text
    .replace(/\n$/, '')
    .split('\n')
    .map((line) => {
      const at = line.indexOf(MASK)
      return at < 0 ? { text: line, redacted: false, before: line } : { text: line, redacted: true, before: line.slice(0, at) }
    }),
)
</script>

<template>
  <div class="main-yaml">
    <p class="main-note">{{ t('config.main.note') }}</p>
    <!-- A copy of these lines skips the secret's: the mask would only break a pasted config. -->
    <pre class="main-pre" tabindex="0" :aria-label="t('config.main.label')"><span
      v-for="(line, i) in lines"
      :key="i"
      class="main-line"
      :class="{ 'main-line--redacted': line.redacted }"
      :data-copy="line.redacted ? 'off' : null"
    ><template v-if="line.redacted">{{ line.before }}<span class="redacted-label">{{ t('config.main.redacted') }}</span></template><template v-else>{{ line.text }}</template>
</span></pre>
  </div>
</template>

<style scoped>
.main-yaml {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.main-note {
  margin: 0;
  font-size: 0.82rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.main-pre {
  margin: 0;
  padding: 12px 14px;
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.78rem;
  line-height: 1.6;
}

.main-pre:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.main-line--redacted {
  user-select: none;
  color: var(--text-muted);
}

.redacted-label {
  padding: 0 6px;
  border: 1px dashed var(--border);
  border-radius: 999px;
  font-family: var(--font-display);
  font-size: 0.72rem;
  font-style: italic;
}
</style>
