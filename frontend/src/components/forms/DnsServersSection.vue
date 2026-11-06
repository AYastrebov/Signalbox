<script setup lang="ts">
// A DNS group's servers (specs/27-protocol-forms.md, "Stage 4", the DNS form): one card per
// item of `dns_servers`, in order, each a server or another DNS group. shoes tries them in
// order (src/config/types/dns.rs:189-198 at v0.3.6), so the cards move up and down. A single
// server written as one value stays one value until a second is added. An empty list passes
// `shoes check` but fails when shoes builds the resolver (dns/builder.rs:857-858), so the list's
// own problem asks for one.
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCardList } from './card-list'
import { pathOf, useForm, useProblems } from './context'
import DnsServerCard, { NEW_DNS_SERVER } from './DnsServerCard.vue'

const props = defineProps<{
  value: unknown
  /** The path to the servers, ending with the key they sit under (`dns_servers` or `dns_server`). */
  segments: string[]
  /** The group's own name: never offered as a member. */
  own: string
}>()
const emit = defineEmits<{ update: [unknown] }>()
const { t } = useI18n()
const form = useForm()
const root = shallowRef<HTMLElement | null>(null)
const cards = useCardList({ value: () => props.value, segments: () => props.segments, emit: (v) => emit('update', v), root, attr: 'dns-server' })

const listProblems = useProblems(() => (cards.single.value ? [] : [pathOf(props.segments)]))
const groups = computed(() => [...form.dnsGroups.keys()].filter((n) => n !== props.own))
</script>

<template>
  <section ref="root" class="cards" :data-section="pathOf(segments)">
    <h3 class="cards-title">{{ t('forms.field.dnsServers') }}</h3>
    <p class="cards-help">{{ t('forms.help.dnsServers') }}</p>
    <p v-for="(p, i) in listProblems.shown()" :key="i" class="cards-error" :role="listProblems.submitted.value ? 'alert' : undefined">
      {{ t(p.messageKey, p.params ?? {}) }}
    </p>
    <fieldset v-for="(s, i) in cards.list.value" :key="cards.keyOf(i)" class="card" :data-dns-server="i">
      <legend class="card-legend">{{ t('forms.dnsServer.legend', { n: i + 1 }) }}</legend>
      <div class="card-actions">
        <button
          type="button"
          class="ui-btn ui-btn--small"
          data-dns-server-up
          :disabled="i === 0"
          :aria-label="t('forms.dnsServer.moveUpLabelled', { n: i + 1 })"
          @click="cards.move(i, i - 1)"
        >
          {{ t('forms.member.moveUp') }}
        </button>
        <button
          type="button"
          class="ui-btn ui-btn--small"
          data-dns-server-down
          :disabled="i === cards.list.value.length - 1"
          :aria-label="t('forms.dnsServer.moveDownLabelled', { n: i + 1 })"
          @click="cards.move(i, i + 1)"
        >
          {{ t('forms.member.moveDown') }}
        </button>
        <button
          type="button"
          class="ui-btn ui-btn--danger ui-btn--small"
          data-dns-server-remove
          :aria-label="t('forms.dnsServer.removeLabelled', { n: i + 1 })"
          @click="cards.remove(i)"
        >
          {{ t('forms.target.remove') }}
        </button>
      </div>
      <DnsServerCard :value="s" :segments="cards.at(i)" :own="own" @update="cards.set(i, $event)" />
    </fieldset>
    <div class="cards-add">
      <button type="button" class="ui-btn ui-btn--tinted" data-dns-server-add @click="cards.add(NEW_DNS_SERVER)">{{ t('forms.dnsServer.add') }}</button>
      <button type="button" class="ui-btn" data-dns-group-add :disabled="!groups.length" @click="cards.add(groups[0])">{{ t('forms.dnsServer.addGroup') }}</button>
    </div>
    <p v-if="!groups.length" class="cards-help">{{ t('forms.dnsServer.noGroups') }}</p>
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
