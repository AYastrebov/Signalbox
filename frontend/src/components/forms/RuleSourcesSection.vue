<script setup lang="ts">
// A rule-set group's files (`rule_source_group`, shoes 0.3.7; specs/27-protocol-forms.md,
// "Stage 4", the rule-set files form): one card per source, in order, each a RuleSourceFields. shoes watches the files but not
// under `--no-reload`, which is how the hub runs it (process.rs:916-926 at v0.3.7), so the
// section says a replaced file needs Reload shoes. The panel doesn't upload files: the paths
// are on the hub's machine. A source can also be a list shoes downloads (spec 28 B11), offered
// once `global_settings.rule_cache_dir` is set; shoes refreshes those itself.
import { shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj } from '../../forms/field-shape'
import { isRemoteSource, newRemoteSource } from '../../forms/routing-rules'
import { useCardList } from './card-list'
import { pathOf, useForm, useProblems } from './context'
import RuleSourceFields from './RuleSourceFields.vue'

const props = defineProps<{
  value: unknown
  /** The path to the files, ending with the key they sit under (`rules` or `rule`). */
  segments: string[]
}>()
const emit = defineEmits<{ update: [unknown] }>()
const { t } = useI18n()
const root = shallowRef<HTMLElement | null>(null)
const cards = useCardList({ value: () => props.value, segments: () => props.segments, emit: (v) => emit('update', v), root, attr: 'source' })

// The list's own problems (empty, mixed); a single file's land on its card instead.
const listProblems = useProblems(() => (cards.single.value ? [] : [pathOf(props.segments)]))

const form = useForm()
/** No cache folder is set, as far as the page knows: a download isn't offered, and the note says where to set one. */
const needsCache = () => form.ruleCacheDir === null

function legend(s: unknown, i: number): string {
  if (isObj(s) && isRemoteSource(s)) {
    const url = typeof s.url === 'string' ? s.url : ''
    return url ? t('forms.ruleSource.legendUrl', { n: i + 1, url }) : t('forms.ruleSource.legendRemote', { n: i + 1 })
  }
  const p = typeof s === 'string' ? s : isObj(s) && typeof s.path === 'string' ? s.path : ''
  return p ? t('forms.ruleSource.legendPath', { n: i + 1, path: p }) : t('forms.ruleSource.legend', { n: i + 1 })
}
</script>

<template>
  <section ref="root" class="cards" :data-section="pathOf(segments)">
    <h3 class="cards-title">{{ t('forms.ruleSource.title') }}</h3>
    <p class="cards-help">{{ t('forms.ruleSource.help') }}</p>
    <p v-for="(p, i) in listProblems.shown()" :key="i" class="cards-error" :role="listProblems.submitted.value ? 'alert' : undefined">
      {{ t(p.messageKey, p.params ?? {}) }}
    </p>
    <fieldset v-for="(s, i) in cards.list.value" :key="cards.keyOf(i)" class="card" :data-source="i">
      <legend class="card-legend">{{ legend(s, i) }}</legend>
      <div class="card-actions">
        <button type="button" class="ui-btn ui-btn--small" data-source-up :disabled="i === 0" :aria-label="t('forms.ruleSource.moveUpLabelled', { n: i + 1 })" @click="cards.move(i, i - 1)">
          {{ t('forms.member.moveUp') }}
        </button>
        <button
          type="button"
          class="ui-btn ui-btn--small"
          data-source-down
          :disabled="i === cards.list.value.length - 1"
          :aria-label="t('forms.ruleSource.moveDownLabelled', { n: i + 1 })"
          @click="cards.move(i, i + 1)"
        >
          {{ t('forms.member.moveDown') }}
        </button>
        <button type="button" class="ui-btn ui-btn--danger ui-btn--small" data-source-remove :aria-label="t('forms.ruleSource.removeLabelled', { n: i + 1 })" @click="cards.remove(i)">
          {{ t('forms.target.remove') }}
        </button>
      </div>
      <RuleSourceFields :value="s" :segments="cards.at(i)" @update="cards.set(i, $event)" />
    </fieldset>
    <div class="cards-add">
      <button type="button" class="ui-btn ui-btn--tinted" data-source-add @click="cards.add('')">{{ t('forms.ruleSource.add') }}</button>
      <button v-if="!needsCache()" type="button" class="ui-btn ui-btn--tinted" data-source-add-remote @click="cards.add(newRemoteSource())">
        {{ t('forms.ruleSource.addRemote') }}
      </button>
    </div>
    <p v-if="needsCache()" class="cards-help cards-note" data-source-needs-cache>
      {{ t('forms.ruleSource.needsCache') }}
      <RouterLink :to="{ name: 'global' }">{{ t('forms.ruleSource.needsCacheLink') }}</RouterLink>
    </p>
  </section>
</template>

<style scoped>
.cards {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

.cards-title {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.cards-help {
  margin-top: -8px;
  font-size: 0.75rem;
  color: var(--text-muted);
}

.cards-note {
  margin-top: 0;
}

.cards-error {
  font-size: 0.78rem;
  color: var(--danger);
}

.card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  min-width: 0;
  margin: 0;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

.card-legend {
  padding: 0 6px;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.card-actions,
.cards-add {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.card-actions {
  justify-content: flex-end;
}

@media (max-width: 480px) {
  .card {
    padding: 12px;
  }
}
</style>
