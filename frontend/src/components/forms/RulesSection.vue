<script setup lang="ts">
// A policy rule group's rules (specs/27-protocol-forms.md, "Stage 4", the rules form): one card
// per rule, in order. Order matters: shoes takes the first rule that matches
// (client_proxy_selector.rs:670-698 at v0.3.6), so the cards move up and down with buttons that
// keep the keyboard focus on the moved card. Traffic no rule matches is blocked
// (client_proxy_selector.rs:583-608), as the help says. A single rule written as one value stays one
// value until a second is added.
import { shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj } from '../../forms/field-shape'
import { useCardList } from './card-list'
import { pathOf, useProblems } from './context'
import RuleCard from './RuleCard.vue'

const props = defineProps<{
  value: unknown
  /** The path to the rules, ending with the key they sit under (`rules` or `rule`). */
  segments: string[]
}>()
const emit = defineEmits<{ update: [unknown] }>()
const { t } = useI18n()
const root = shallowRef<HTMLElement | null>(null)
const cards = useCardList({ value: () => props.value, segments: () => props.segments, emit: (v) => emit('update', v), root, attr: 'rule' })

// The list's own problems (empty); a single rule's land on its card instead.
const listProblems = useProblems(() => (cards.single.value ? [] : [pathOf(props.segments)]))

/** A new rule: allow, one empty condition to fill in. */
const addRule = () => cards.add({ masks: { domain_suffix: [''] }, action: 'allow' })
</script>

<template>
  <section ref="root" class="cards" :data-section="pathOf(segments)">
    <h3 class="cards-title">{{ t('forms.rule.title') }}</h3>
    <p class="cards-help">{{ t('forms.rule.help') }}</p>
    <p v-for="(p, i) in listProblems.shown()" :key="i" class="cards-error" :role="listProblems.submitted.value ? 'alert' : undefined">
      {{ t(p.messageKey, p.params ?? {}) }}
    </p>
    <fieldset v-for="(r, i) in cards.list.value" :key="cards.keyOf(i)" class="card" :data-rule="i">
      <legend class="card-legend">{{ t('forms.rule.legend', { n: i + 1 }) }}</legend>
      <div class="card-actions">
        <button type="button" class="ui-btn ui-btn--small" data-rule-up :disabled="i === 0" :aria-label="t('forms.rule.moveUpLabelled', { n: i + 1 })" @click="cards.move(i, i - 1)">
          {{ t('forms.member.moveUp') }}
        </button>
        <button
          type="button"
          class="ui-btn ui-btn--small"
          data-rule-down
          :disabled="i === cards.list.value.length - 1"
          :aria-label="t('forms.rule.moveDownLabelled', { n: i + 1 })"
          @click="cards.move(i, i + 1)"
        >
          {{ t('forms.member.moveDown') }}
        </button>
        <button type="button" class="ui-btn ui-btn--danger ui-btn--small" data-rule-remove :aria-label="t('forms.rule.removeLabelled', { n: i + 1 })" @click="cards.remove(i)">
          {{ t('forms.target.remove') }}
        </button>
      </div>
      <RuleCard :value="isObj(r) ? r : {}" :segments="cards.at(i)" @update="cards.set(i, $event)" />
    </fieldset>
    <div class="cards-add">
      <button type="button" class="ui-btn ui-btn--tinted" data-rule-add @click="addRule">{{ t('forms.rule.add') }}</button>
    </div>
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
