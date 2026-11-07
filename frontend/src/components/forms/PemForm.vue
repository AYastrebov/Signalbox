<script setup lang="ts">
// A `pem` entry's form (specs/27-protocol-forms.md, "Stage 4", A PEM): a name and exactly one of
// `path` and `data` (NamedPem, src/config/types/groups.rs:501-577 at v0.3.6). The choice switches
// between them and keeps the other in memory. A relative `path` is read from shoes' working
// directory (src/config/pem.rs:514-519), the config dir since the hub runs shoes there, so the
// form shows where it resolves. `data` may hold a private key, so it's a secret: once entered
// it folds to what it holds (PEM text · 1 certificate · a private key) behind Show, as the
// other secret fields hide behind Show, and nothing here logs it.
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { withKey, type Obj } from '../../forms/field-shape'
import { PEM_FIELDS } from '../../forms/registry'
import type { Schema } from '../../lib/schema-walk'
import { resolvedPath } from '../../lib/paths'
import { pemContents } from '../certificates/certificate-info'
import { useForm, useProblems } from './context'
import FieldGroup from './FieldGroup.vue'
import FieldShell from './FieldShell.vue'

type Mode = 'path' | 'data'

const props = defineProps<{ value: Obj; parts: Schema[] }>()
const emit = defineEmits<{ update: [Obj] }>()
const { t } = useI18n()
const form = useForm()

const has = (k: string) => Object.hasOwn(props.value, k)
const mode = computed<Mode>(() => (has('data') && !has('path') ? 'data' : 'path'))
const str = (v: unknown) => (typeof v === 'string' ? v : '')

const memory = new Map<Mode, unknown>()
function pick(next: Mode) {
  if (next === mode.value) return
  const other: Mode = next === 'path' ? 'data' : 'path'
  if (has(other)) memory.set(other, props.value[other])
  let out = withKey(props.value, other, undefined)
  if (!has(next)) out = withKey(out, next, memory.get(next) ?? '')
  emit('update', out)
}
const set = (key: Mode, v: string) => emit('update', withKey(props.value, key, v))

const path = computed(() => str(props.value.path))
const resolved = computed(() => resolvedPath(path.value, form.dirs))
const data = computed(() => str(props.value.data))
// An entry that came with text opens folded; a new one opens on the text box.
const revealed = shallowRef(data.value === '')
const contents = computed(() => pemContents(data.value))

const pathProblems = useProblems(() => 'path')
const dataProblems = useProblems(() => 'data')
</script>

<template>
  <FieldGroup :value="value" :fields="PEM_FIELDS" :parts="parts" :segments="[]" name="root" :custom="['path', 'data']" @update="emit('update', $event)">
    <template #field-path>
      <FieldShell path="pem.mode" :label="t('forms.pem.mode')" :help="t(`forms.pem.${mode}Help`)" :problems="[]" :submitted="false">
        <template #default="{ id, describedby }">
          <select :id="id" class="form-input" data-pem-mode :value="mode" :aria-describedby="describedby" @change="pick(($event.target as HTMLSelectElement).value as Mode)">
            <option value="path">{{ t('forms.pem.path') }}</option>
            <option value="data">{{ t('forms.pem.data') }}</option>
          </select>
        </template>
      </FieldShell>
      <FieldShell
        v-if="has('path') || mode === 'path'"
        path="path"
        :label="t('forms.field.pemPath')"
        :help="t('forms.help.pemPath')"
        :problems="pathProblems.shown()"
        :submitted="pathProblems.submitted.value"
        @touch="pathProblems.touch()"
      >
        <template #default="{ id, describedby, invalid }">
          <input
            :id="id"
            class="form-input"
            type="text"
            :value="path"
            :aria-describedby="describedby"
            :aria-invalid="invalid"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            @input="set('path', ($event.target as HTMLInputElement).value)"
          />
          <p v-if="resolved" class="pem-resolved" data-pem-resolved>{{ t('forms.pem.resolved', { path: resolved }) }}</p>
        </template>
      </FieldShell>
    </template>
    <template #field-data>
      <FieldShell
        v-if="has('data')"
        path="data"
        :label="t('forms.field.pemData')"
        :help="t('forms.help.pemData')"
        :problems="dataProblems.shown()"
        :submitted="dataProblems.submitted.value"
        @touch="dataProblems.touch()"
      >
        <template #default="{ id, describedby, invalid }">
          <template v-if="revealed">
            <textarea
              :id="id"
              class="form-input pem-text"
              rows="8"
              :value="data"
              :placeholder="t('forms.certificate.pemPlaceholder')"
              :aria-describedby="describedby"
              :aria-invalid="invalid"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              @input="set('data', ($event.target as HTMLTextAreaElement).value)"
            />
            <div v-if="data" class="form-row">
              <button type="button" class="ui-btn ui-btn--small" data-pem-hide :aria-label="t('forms.pem.hideLabelled')" @click="revealed = false">{{ t('forms.pem.hide') }}</button>
            </div>
          </template>
          <div v-else class="form-row pem-folded">
            <span :id="id" class="pem-summary" data-pem-summary>{{ contents }}</span>
            <button type="button" class="ui-btn ui-btn--small" data-pem-show :aria-label="t('forms.pem.showLabelled')" :aria-describedby="describedby" @click="revealed = true">
              {{ t('forms.control.show') }}
            </button>
          </div>
        </template>
      </FieldShell>
    </template>
  </FieldGroup>
</template>

<style scoped>
.pem-resolved {
  margin: 4px 0 0;
  font-family: var(--font-mono);
  font-size: 0.76rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.pem-text {
  font-family: var(--font-mono);
  font-size: 0.78rem;
}

.pem-folded {
  align-items: center;
}

.pem-summary {
  flex: 1 1 auto;
  min-width: 0;
  font-family: var(--font-mono);
  font-size: 0.8rem;
  color: var(--text-secondary);
}
</style>
