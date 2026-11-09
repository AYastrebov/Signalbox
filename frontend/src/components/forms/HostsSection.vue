<script setup lang="ts">
// A DNS group's static hosts (specs/28-shoes-0.3.7.md, B2; StaticHosts, src/dns/hosts.rs:22-64
// at v0.3.7): one card per hostname, with its addresses. forms/hosts.ts reads and writes the
// map; the rows live here, so a host not named yet or a name typed twice is kept on screen and
// reported, not written. dnsGroupRules (forms/routing-rules.ts) checks names and addresses.
import { shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { readHosts, unwritable, writeHosts, type HostRow } from '../../forms/hosts'
import { pathOf, useProblems } from './context'
import FieldShell from './FieldShell.vue'

const props = defineProps<{
  /** A value readHosts can read (the form shows any other as YAML). */
  value: unknown
  /** The path to the value (`hosts`). */
  segments: string[]
}>()
const emit = defineEmits<{ update: [unknown] }>()
const { t } = useI18n()

const rows = shallowRef<HostRow[]>(readHosts(props.value) ?? [])
// The value written last: an echo of it keeps the rows (an unnamed one included).
let written: unknown = props.value
watch(
  () => props.value,
  (v) => {
    if (v === written) return
    written = v
    rows.value = readHosts(v) ?? []
  },
)

// Examples, not copy: a name and an address as typed.
const HOST_EXAMPLE = 'nas.home.arpa'
const IP_EXAMPLE = '192.168.1.10'

const path = pathOf(props.segments)
const problems = useProblems(() => path, true)

function report() {
  const bad = unwritable(rows.value)
  problems.report(
    bad === null ? null : bad.kind === 'noName' ? { messageKey: 'forms.hosts.noName' } : { messageKey: 'forms.hosts.sameName', params: { name: bad.name } },
  )
}
report()

function write(next: HostRow[]) {
  rows.value = next
  problems.touch()
  report()
  written = writeHosts(next, props.value)
  emit('update', written)
}
const setAt = (i: number, r: HostRow) => write(rows.value.map((x, j) => (j === i ? r : x)))
const setHost = (i: number, host: string) => setAt(i, { ...rows.value[i], host: host.trim() })
const setIp = (i: number, j: number, ip: string) => setAt(i, { ...rows.value[i], ips: rows.value[i].ips.map((x, k) => (k === j ? ip.trim() : x)) })
const addIp = (i: number) => setAt(i, { ...rows.value[i], ips: [...rows.value[i].ips, ''] })
const removeIp = (i: number, j: number) => setAt(i, { ...rows.value[i], ips: rows.value[i].ips.filter((_, k) => k !== j) })
const remove = (i: number) => write(rows.value.filter((_, j) => j !== i))
const add = () => write([...rows.value, { host: '', ips: [''], list: false }])

const OWN = new Set(['forms.hosts.noName', 'forms.hosts.sameName'])
const NAME = new Set(['forms.problem.dns.hostsName', 'forms.problem.dns.hostsDuplicate'])

/** The row the section's own report is about: the first unnamed one, or the first repeat. */
const culprit = () => {
  const seen = new Set<string>()
  return rows.value.findIndex((r) => {
    if (r.host === '' || seen.has(r.host)) return true
    seen.add(r.host)
    return false
  })
}

/**
 * A card's problems: those at `hosts.<name>`, at one of its addresses (`hosts.<name>.<n>`), and
 * the section's own report when this row is the one it's about. Paths are compared whole, never
 * split, since a hostname has dots of its own.
 */
function shownFor(i: number) {
  const r = rows.value[i]
  const own = problems.shown().filter((p) => p.path === path && OWN.has(p.messageKey) && culprit() === i)
  if (r.host === '' || own.length) return own
  const base = pathOf([...props.segments, r.host])
  return problems.shown().filter((p) => p.path === base || (p.path.startsWith(`${base}.`) && /^\d+$/.test(p.path.slice(base.length + 1))))
}
/** Whether the hostname field has a problem (its own, or the card's report). */
const nameInvalid = (i: number) => shownFor(i).some((p) => NAME.has(p.messageKey) || OWN.has(p.messageKey))
/** Whether address `j` has a problem: at its index, or at the host when it's written as one. */
function ipInvalid(i: number, j: number) {
  const r = rows.value[i]
  const base = pathOf([...props.segments, r.host])
  const at = r.list || r.ips.length !== 1 ? `${base}.${j}` : base
  return shownFor(i).some((p) => p.path === at && !NAME.has(p.messageKey) && !OWN.has(p.messageKey))
}
/** Problems on the whole value (the schema's), shown above the cards. */
const sectionShown = () => problems.shown().filter((p) => p.path === path && !OWN.has(p.messageKey))
</script>

<template>
  <fieldset class="hosts" data-section="hosts">
    <legend class="hosts-title">{{ t('forms.hosts.title') }}</legend>
    <p v-for="(p, k) in sectionShown()" :key="k" class="hosts-problem" :role="problems.submitted.value ? 'alert' : undefined">
      {{ t(p.messageKey, p.params ?? {}) }}
    </p>
    <p v-if="!rows.length" class="hosts-note">{{ t('forms.hosts.empty') }}</p>
    <FieldShell
      v-for="(r, i) in rows"
      :key="i"
      group
      :path="`${path}.${r.host || i}`"
      :label="t('forms.hosts.legend', { n: i + 1 })"
      :problems="shownFor(i)"
      :submitted="problems.submitted.value"
      :data-host="i"
      @touch="problems.touch()"
    >
      <template #default="{ describedby }">
        <div class="form-row">
          <input
            class="form-input"
            data-host-name
            type="text"
            :value="r.host"
            :placeholder="HOST_EXAMPLE"
            autocapitalize="off"
            autocomplete="off"
            spellcheck="false"
            :aria-label="t('forms.hosts.hostLabel', { n: i + 1 })"
            :aria-describedby="describedby"
            :aria-invalid="nameInvalid(i)"
            @input="setHost(i, ($event.target as HTMLInputElement).value)"
          />
          <button type="button" class="ui-btn ui-btn--ghost ui-btn--small" data-host-remove :aria-label="t('forms.hosts.removeLabelled', { n: i + 1 })" @click="remove(i)">
            {{ t('forms.hosts.remove') }}
          </button>
        </div>
        <div v-for="(ip, j) in r.ips" :key="j" class="form-row">
          <input
            class="form-input"
            data-host-ip
            type="text"
            inputmode="decimal"
            :value="ip"
            :placeholder="IP_EXAMPLE"
            autocapitalize="off"
            autocomplete="off"
            spellcheck="false"
            :aria-label="t('forms.hosts.ipLabel', { n: i + 1, m: j + 1 })"
            :aria-describedby="describedby"
            :aria-invalid="ipInvalid(i, j)"
            @input="setIp(i, j, ($event.target as HTMLInputElement).value)"
          />
          <button
            v-if="r.ips.length > 1"
            type="button"
            class="ui-btn ui-btn--ghost ui-btn--small"
            data-host-ip-remove
            :aria-label="t('forms.hosts.removeIpLabelled', { n: i + 1, m: j + 1 })"
            @click="removeIp(i, j)"
          >
            {{ t('forms.target.remove') }}
          </button>
        </div>
        <div>
          <button type="button" class="ui-btn ui-btn--small" data-host-ip-add @click="addIp(i)">{{ t('forms.hosts.addIp') }}</button>
        </div>
      </template>
    </FieldShell>
    <div class="hosts-add">
      <button type="button" class="ui-btn ui-btn--tinted ui-btn--small" data-host-add @click="add">{{ t('forms.hosts.add') }}</button>
    </div>
  </fieldset>
</template>

<style scoped>
.hosts {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.hosts-title {
  padding: 0;
  margin-bottom: 6px;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-primary);
}

.hosts > .field {
  padding: 12px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-sm);
}

.hosts-problem {
  font-size: 0.78rem;
  color: var(--danger);
}

.hosts-note {
  font-size: 0.75rem;
  color: var(--text-muted);
}

.hosts-add {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
