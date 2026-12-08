<script lang="ts">
import { ConfError } from '../../forms/wireguard-conf'

type Translate = (key: string, params: Record<string, unknown>) => string

/** What went wrong with an import, for the dialog to show. */
export function confProblem(t: Translate, e: unknown): string {
  if (!(e instanceof ConfError)) return t('forms.import.problem.failed', { message: e instanceof Error ? e.message : String(e) })
  const text = t(`forms.import.problem.${e.key}`, e.params)
  return e.file ? t('forms.import.problem.inFile', { file: e.file, problem: text }) : text
}
</script>

<script setup lang="ts">
// Choosing a WireGuard or AmneziaWG `.conf` to import (specs/32-amneziawg.md, stage 4): files, or
// the text of one pasted. The panel reads them here; nothing is sent until the dialog goes on.
import { computed, shallowRef, useId, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ConfFile } from '../../forms/wireguard-conf'

const props = defineProps<{ multiple?: boolean; hint?: string; /** Why the files were refused. */ problem?: string | null }>()
const files = defineModel<ConfFile[]>({ required: true })
const { t } = useI18n()
const id = useId()

/** Far above any real one, and small enough to read in one go. */
const MAX_BYTES = 1024 * 1024
/** How every one begins, in any language. */
const FIRST_LINE = '[Interface]'
const tooBig = shallowRef<string | null>(null)
const input = useTemplateRef<HTMLInputElement>('input')

const chosen = computed(() => files.value.filter((f) => f.name))
const pasted = computed(() => files.value.find((f) => !f.name)?.text ?? '')

async function choose(e: Event) {
  const list = [...((e.target as HTMLInputElement).files ?? [])]
  if (!list.length) return
  const big = list.find((f) => f.size > MAX_BYTES)
  tooBig.value = big ? t('forms.import.tooBig', { file: big.name }) : null
  if (!big) files.value = await Promise.all(list.map(async (f) => ({ name: f.name, text: await f.text() })))
  // The same file can be chosen again.
  if (input.value) input.value.value = ''
}

function paste(e: Event) {
  const text = (e.target as HTMLTextAreaElement).value
  files.value = text.trim() ? [{ name: '', text }] : []
}

function clear() {
  files.value = []
  input.value?.focus()
}
</script>

<template>
  <div class="conf">
    <p v-if="hint" :id="`${id}-hint`" class="conf-hint">{{ hint }}</p>
    <div class="conf-row">
      <label class="ui-btn ui-btn--small conf-choose">
        <input
          ref="input"
          class="conf-file"
          type="file"
          :multiple="props.multiple"
          :aria-describedby="hint ? `${id}-hint` : undefined"
          data-test="conf-file"
          @change="choose"
        />
        {{ t(props.multiple ? 'forms.import.chooseFiles' : 'forms.import.chooseFile') }}
      </label>
      <button v-if="chosen.length" type="button" class="ui-btn ui-btn--small" data-test="conf-clear" @click="clear">{{ t('forms.import.clear') }}</button>
    </div>
    <p v-if="tooBig" class="conf-error" role="alert">{{ tooBig }}</p>
    <ul v-if="chosen.length" class="conf-names" aria-live="polite" data-test="conf-names">
      <li v-for="(f, i) in chosen" :key="i">{{ f.name }}</li>
    </ul>
    <template v-else>
      <label class="conf-label" :for="`${id}-text`">{{ t('forms.import.paste') }}</label>
      <textarea
        :id="`${id}-text`"
        class="conf-text"
        rows="4"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        :placeholder="FIRST_LINE"
        :value="pasted"
        data-test="conf-text"
        @input="paste"
      />
    </template>
    <p v-if="problem" class="conf-error" role="alert" data-test="add-error">{{ problem }}</p>
  </div>
</template>

<style scoped>
.conf {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.conf-hint {
  margin: 0;
  color: var(--text-muted);
  font-size: 0.78rem;
  line-height: 1.5;
}

.conf-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.conf-choose {
  position: relative;
  cursor: pointer;
}

/* The label is the button; the input keeps the focus and the keyboard. */
.conf-file {
  position: absolute;
  inset: 0;
  opacity: 0;
  font-size: 0;
  cursor: pointer;
}

.conf-choose:has(:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.conf-names {
  margin: 0;
  padding: 0;
  list-style: none;
  font-family: var(--font-mono);
  font-size: 0.8rem;
  overflow-wrap: anywhere;
}

.conf-label {
  color: var(--text-secondary);
  font-size: 0.78rem;
}

.conf-text {
  width: 100%;
  min-height: 84px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.8rem;
  resize: vertical;
}

.conf-error {
  margin: 0;
  color: var(--danger);
  font-size: 0.82rem;
}
</style>
