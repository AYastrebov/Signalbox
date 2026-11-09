<script setup lang="ts">
// `global_settings.rule_cache_dir` (specs/28-shoes-0.3.7.md, B3): where shoes keeps downloaded
// remote rule sources so they survive restarts (rule_set/mod.rs:544-586 at v0.3.7). The hub's
// systemd unit can write only under its data dir or the config dir, so the field offers
// `<dirs.data>/rule-cache` while it's empty. A relative path resolves against the config dir,
// as shoes anchors it, and the field says where. A change restarts shoes (impact.rs).
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { FieldSpec } from '../../forms/registry/types'
import { RULE_CACHE_DIR_NAME } from '../../forms/registry'
import { resolvedPath } from '../../lib/paths'
import { pathOf, useForm, useProblems } from './context'
import FieldShell from './FieldShell.vue'

const props = defineProps<{ spec: FieldSpec; value: unknown; segments: string[] }>()
const emit = defineEmits<{ update: [unknown] }>()
const { t } = useI18n()
const form = useForm()

const path = computed(() => pathOf(props.segments))
const problems = useProblems(() => path.value)
const text = computed(() => (typeof props.value === 'string' ? props.value : ''))
const proposal = computed(() => (form.dirs ? `${form.dirs.data.replace(/\/+$/, '')}/${RULE_CACHE_DIR_NAME}` : null))
const resolved = computed(() => resolvedPath(text.value, form.dirs))

// An emptied field writes no key: shoes then keeps remote sources in memory only.
const write = (v: string) => emit('update', v === '' ? undefined : v)
</script>

<template>
  <FieldShell
    :path="path"
    :label="t('forms.field.ruleCacheDir')"
    :help="t('forms.help.ruleCacheDir')"
    :problems="problems.shown()"
    :submitted="problems.submitted.value"
    @touch="problems.touch()"
  >
    <template #default="{ id, describedby, invalid }">
      <input
        :id="id"
        class="form-input"
        type="text"
        data-rule-cache-dir
        :value="text"
        :placeholder="proposal ?? undefined"
        :aria-describedby="describedby"
        :aria-invalid="invalid"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        @input="write(($event.target as HTMLInputElement).value)"
      />
      <p v-if="resolved" class="cache-dir-note" data-rule-cache-resolved>{{ t('forms.ruleCacheDir.resolved', { path: resolved }) }}</p>
      <div v-if="!text && proposal">
        <button type="button" class="ui-btn ui-btn--small cache-dir-use" data-rule-cache-use @click="write(proposal)">
          {{ t('forms.ruleCacheDir.use', { path: proposal }) }}
        </button>
      </div>
    </template>
  </FieldShell>
</template>

<style scoped>
.cache-dir-note {
  font-size: 0.75rem;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}
.cache-dir-use {
  /* A long data dir wraps rather than pushing the button past the screen. */
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: start;
}
</style>
