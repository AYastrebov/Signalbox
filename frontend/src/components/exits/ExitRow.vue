<script setup lang="ts">
// One way out (specs/37-exits-and-routing.md): what it is, whether it works, what goes through it
// now, who uses it, and the buttons that change it. This server, an exit (one server is one line, a
// group has its members under it) and a server written into a rule all show here. The config's part
// (`row`) and the controller's (`live`) each may be missing: the row shows what the other knows.
// Panel rows show Edit and put the rest behind More (row-menu.ts); YAML editor rows offer Adopt;
// main.yaml rows are read-only.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { RouteLocationRaw } from 'vue-router'
import type { EntryAction } from '../../composables/useEntriesPage'
import type { ManualResult } from '../../composables/useProxies'
import { useSettingsStore } from '../../stores/settings'
import type { GroupProxy, Proxy } from '../../types/api'
import type { EntryRow } from '../../types/hub'
import { newestDelay } from '../../utils/delay'
import { formatRate } from '../../utils/format'
import type { Load } from '../../utils/proxyLoad'
import ActionMenu from '../common/ActionMenu.vue'
import EntryRowDraft from '../config/EntryRowDraft.vue'
import type { UseRef } from '../config/entry-link'
import { rowMenuItems, type RowMenuAction } from '../config/row-menu'
import DelayBadge from './DelayBadge.vue'
import DelaySparkline from './DelaySparkline.vue'
import ExitMember from './ExitMember.vue'
import type { ExitMember as Member } from './exit-rows'

export interface ExitItem {
  key: string
  /** Its element's id, for links to it (`#proxy-<name>`), and its members' by their keys. */
  anchor: string
  anchors: ReadonlyMap<string, string>
  label: string
  named: boolean
  /** The config's entry: null for This server, a server in a rule, and an exit only the controller has. */
  row: EntryRow | null
  /** The controller's group: null where it isn't one, or isn't running. */
  live: GroupProxy | null
  /** Round robin, Selector or URL test (an unknown one as written); null for one server. */
  typeLabel: string | null
  /** The one server it is. */
  server: Member | null
  members: Member[]
  note?: string
  /** The controller's names it goes by: its latency and whether it's being tested are theirs. */
  names: string[]
  /** What goes through it now, and where Connections shows it. */
  load: Load | undefined
  connections: RouteLocationRaw | null
  usedBy: Pick<UseRef, 'key' | 'text' | 'to'>[]
  /** Nothing names it, in any source: false where that can't be known. */
  unused: boolean
  /** A draft of the row in this browser: the row shows its marker. */
  draft?: boolean
  canUp: boolean
  canDown: boolean
}

/** What the controller says now, for every row. `proxies` is null while it doesn't answer. */
export interface ExitsLive {
  proxies: Record<string, Proxy> | null
  memberLoads: ReadonlyMap<string, ReadonlyMap<string, Load>>
  testing: ReadonlySet<string>
  results: ReadonlyMap<string, ManualResult>
  errors: ReadonlyMap<string, string>
  switching: ReadonlySet<string>
  /** What an exit that is another's member is, and the controller's names it goes by. */
  exits: ReadonlyMap<string, { about: string; names: string[] }>
  /** Whether a selector's choice survives a restart (`cache_file_path`); null where the config can't say. */
  kept: boolean | null
  /** Where that is set, when this hub can. */
  cacheLink: RouteLocationRaw | null
}

const props = defineProps<{ item: ExitItem; live: ExitsLive; selected: boolean; arrived: boolean; adoptable: boolean; busy: boolean }>()
const emit = defineEmits<{ action: [EntryAction]; select: [member: string]; test: []; testMember: [member: string] }>()
const { t } = useI18n()
const settings = useSettingsStore()

/** The config key the selector note links to; it's never translated. */
const CACHE_KEY = 'cache_file_path'

const row = computed(() => props.item.row)
const panel = computed(() => row.value?.source === 'panel')
const disabled = computed(() => panel.value && row.value?.enabled === false)
const menu = computed(() => rowMenuItems(t, { off: disabled.value, moves: { up: props.item.canUp, down: props.item.canDown } }))
const choose = (a: RowMenuAction) => emit('action', a as EntryAction)

const group = computed(() => props.item.live)
const selector = computed(() => group.value?.type === 'Selector')
const urlTest = computed(() => group.value?.type === 'URLTest')
const running = computed(() => !!props.live.proxies && props.item.names.some((n) => n in props.live.proxies!))
const proxy = computed(() => props.item.names.map((n) => props.live.proxies?.[n]).find(Boolean))
const testing = computed(() => props.item.names.some((n) => props.live.testing.has(n)))
const delay = computed(() => newestDelay(props.item.names, props.live.proxies, props.live.results))
const udpDiffers = computed(() => urlTest.value && !!group.value?.udpNow && group.value.udpNow !== group.value.now)

const HEALTH = new Set(['healthy', 'dead', 'stale', 'unprobed'])
const health = computed(() => (urlTest.value ? (group.value?.health ?? null) : null))

const about = computed(() => [props.item.server?.what, props.item.server?.address].filter(Boolean).join(' · '))
/** The server's own name, where Connections shows one the exit's doesn't give away (`nl-1` is nl's). */
const serverName = computed(() => {
  const s = props.item.server
  return props.item.row && s?.name && s.name !== props.item.label && s.name !== `${props.item.label}-1` ? s.name : null
})

const members = computed(() => {
  const loads = group.value ? props.live.memberLoads.get(group.value.name) : undefined
  const total = [...(loads?.values() ?? [])].reduce((sum, l) => sum + l.rate, 0)
  return props.item.members.map((m) => {
    const exit = m.exit ? props.live.exits.get(m.exit) : undefined
    const names = [...new Set([m.control, ...(exit?.names ?? [])])].filter((n): n is string => !!n)
    const load = m.control ? loads?.get(m.control) : undefined
    return {
      m,
      load,
      // An open connection that moves nothing still shows a sliver.
      share: !load ? 0 : total > 0 ? load.rate / total : 0.02,
      about: exit?.about ?? '',
      live: !!group.value && !!m.control && !!props.live.proxies?.[m.control],
      delay: newestDelay(names, props.live.proxies, props.live.results),
      testing: names.some((n) => props.live.testing.has(n)),
    }
  })
})
</script>

<template>
  <li :id="item.anchor" class="exit" :class="{ 'exit--selected': selected, 'exit--arrived': arrived, 'exit--off': disabled }" :aria-current="selected ? 'true' : undefined" data-test="exit-row">
    <div :id="item.server ? item.anchors.get(item.server.key) : undefined" class="exit-about">
      <div class="exit-head">
        <button v-if="panel" type="button" class="exit-name exit-name--link touch-target" :disabled="busy" @click="emit('action', 'edit')">{{ item.label }}</button>
        <span v-else class="exit-name" :class="{ 'exit-name--text': !item.named }">{{ item.label }}</span>
        <span v-if="item.typeLabel" class="exit-chip exit-type" data-test="exit-type">{{ item.typeLabel }}</span>
        <span v-if="proxy && !proxy.udp" class="exit-chip" data-test="exit-tcp">{{ t('exits.tcpOnly') }}</span>
        <span v-if="row && !panel" class="exit-chip" :data-source="row.source" data-test="exit-source">{{ t(`listeners.source.${row.source}`) }}</span>
        <span v-if="disabled" class="exit-chip" data-test="exit-disabled"><span class="off-shape" aria-hidden="true" />{{ t('listeners.disabled') }}</span>
        <span v-if="health" class="health" :class="`health--${health}`" data-test="exit-health"><span class="health-shape" aria-hidden="true" />{{ HEALTH.has(health) ? t(`exits.health.${health}`) : health }}</span>
      </div>

      <p v-if="about || serverName" class="exit-what" data-test="exit-what"><template v-if="serverName">{{ serverName }} · </template>{{ about }}</p>
      <p v-if="item.note" class="exit-note">{{ item.note }}</p>
      <p v-if="selector" class="exit-note" data-test="exit-selector-note">
        <template v-if="live.kept !== null">
          {{ t('exits.selector.newOnly') }} {{ t(live.kept ? 'exits.selector.kept' : 'exits.selector.forgotten') }}.
          <RouterLink v-if="!live.kept && live.cacheLink" :to="live.cacheLink" class="exit-link touch-target" data-test="cache-link">{{ t('exits.selector.setting') }}</RouterLink>
        </template>
        <i18n-t v-else keypath="exits.selector.note" scope="global">
          <template #link><a class="exit-link touch-target" href="https://shoes-rs.github.io/routing/clash-controller/" target="_blank" rel="noopener"><code>{{ CACHE_KEY }}</code></a></template>
        </i18n-t>
      </p>
      <p v-else-if="urlTest" class="exit-note" data-test="exit-urltest-note">
        <i18n-t v-if="group?.testUrl" keypath="exits.urlTest.url" scope="global">
          <template #url><span class="exit-url">{{ group.testUrl }}</span></template>
        </i18n-t>
        <template v-else>{{ t('exits.urlTest.picks') }}</template>
      </p>

      <p v-if="item.usedBy.length" class="exit-used" data-test="exit-used-by">
        <span class="exit-used-label">{{ t('exits.usedBy.label') }}</span>
        <!-- Each user and its comma are one flex item, so the comma sits against the name; the comma is read out too, so the users don't run together. -->
        <span v-for="(u, i) in item.usedBy" :key="u.key" data-test="exit-use"
          ><RouterLink v-if="u.to" :to="u.to" class="exit-link exit-link--use touch-target">{{ u.text }}</RouterLink><span v-else class="exit-use-name">{{ u.text }}</span
          ><template v-if="i < item.usedBy.length - 1">,</template></span
        >
      </p>
      <p v-else-if="item.unused" class="exit-used exit-used-label" data-test="exit-unused">{{ t('exits.usedBy.none') }}</p>
    </div>

    <div v-if="running" class="exit-now" data-test="exit-now">
      <span v-if="!item.typeLabel" class="exit-delay">
        <DelayBadge :state="delay.state" :testing="testing" />
        <DelaySparkline v-if="delay.history.length > 1" :history="delay.history" />
      </span>
      <RouterLink v-if="item.load && item.connections" :to="item.connections" class="exit-load exit-load--link touch-target" :title="t('exits.connections', { name: item.label })" data-test="exit-load">{{
        t('exits.live.open', { rate: formatRate(item.load.rate, settings.byteUnits), n: item.load.count }, item.load.count)
      }}</RouterLink>
      <span v-else class="exit-load" data-test="exit-load">{{ t('exits.live.idle') }}</span>
    </div>

    <div v-if="running || panel || row" class="exit-actions" role="group" :aria-label="t('listeners.actions.label', { name: item.label })">
      <button v-if="running" type="button" class="ui-btn ui-btn--small exit-test" :disabled="testing" :aria-label="t('exits.testLabel', { name: item.label })" data-test="exit-test" @click="emit('test')">{{ t('exits.test') }}</button>
      <template v-if="panel">
        <button type="button" class="ui-btn ui-btn--small" :disabled="busy" data-test="action-edit" @click="emit('action', 'edit')">{{ t('listeners.actions.edit') }}</button>
        <ActionMenu :name="item.label" :items="menu" :disabled="busy" @select="choose" />
      </template>
      <button v-else-if="row?.source === 'custom' && adoptable && row.entry" type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="busy" data-test="action-adopt" @click="emit('action', 'adopt')">
        {{ t('listeners.actions.adopt') }}
      </button>
      <span v-else-if="row?.source === 'main'" class="exit-hint">{{ t('listeners.readOnly') }}</span>
    </div>

    <p v-if="group && live.errors.get(group.name)" class="exit-error" role="alert" data-test="exit-error">{{ live.errors.get(group.name) }}</p>
    <EntryRowDraft v-if="panel && item.draft" class="exit-wide" :label="item.label" :busy="busy" @resume="emit('action', 'resumeDraft')" @discard="emit('action', 'discardDraft')" />

    <template v-if="item.typeLabel">
      <ul v-if="item.members.length" class="exit-members" :aria-label="t('exits.members')">
        <ExitMember
          v-for="x in members"
          :id="item.anchors.get(x.m.key)"
          :key="x.m.key"
          :member="x.m"
          :about="x.about"
          :live="x.live"
          :current="!!group && !!x.m.control && group.now === x.m.control"
          :selectable="selector && x.live"
          :load="x.load"
          :share="x.share"
          :delay="x.delay"
          :testing="x.testing"
          :tag="udpDiffers && group?.udpNow === x.m.control ? 'UDP' : undefined"
          :busy="!!group && live.switching.has(group.name)"
          @select="emit('select', x.m.control!)"
          @test="emit('testMember', x.m.control!)"
        />
      </ul>
      <p v-else class="exit-hint exit-wide">{{ t('exits.noMembers') }}</p>
    </template>
  </li>
</template>

<style scoped>
/* What it is, what it does now, and the buttons: one line where the list has the room. */
.exit {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
  min-width: 0;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
  border-left: 3px solid transparent;
  scroll-margin-top: 90px;
}

.exit:last-child {
  border-bottom: none;
}

.exit--arrived {
  border-left-color: var(--border-accent);
}

.exit--selected {
  border-left-color: var(--accent);
  background: var(--accent-glow);
}

.exit-about {
  display: flex;
  flex: 1 1 100%;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.exit-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  min-width: 0;
}

.exit-name {
  font-family: var(--font-mono);
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

/* This server: the panel's words, not a value. */
.exit-name--text {
  font-family: var(--font-display);
}

.exit-name--link {
  padding: 0;
  border: none;
  background: none;
  cursor: pointer;
  text-align: left;
}

.exit-name--link:hover:not(:disabled) {
  color: var(--accent);
  text-decoration: underline;
}

.exit-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 0.7rem;
  color: var(--text-secondary);
}

.exit-type {
  color: var(--text-primary);
}

.off-shape {
  width: 8px;
  height: 8px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
}

/* Text plus shape: circle healthy, ring stale, cross dead, dashed unprobed. */
.health {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 0.74rem;
  font-weight: 500;
  color: var(--text-muted);
}

.health-shape {
  width: 8px;
  height: 8px;
  border: 1px dashed currentColor;
  border-radius: 50%;
}

.health--healthy {
  color: var(--online);
}

.health--healthy .health-shape {
  border: none;
  background: currentColor;
}

.health--stale {
  color: var(--warning);
}

.health--stale .health-shape {
  border: 2px solid currentColor;
}

.health--dead {
  color: var(--danger);
}

.health--dead .health-shape {
  border: none;
  border-radius: 0;
  background:
    linear-gradient(45deg, transparent 40%, currentColor 40% 60%, transparent 60%),
    linear-gradient(-45deg, transparent 40%, currentColor 40% 60%, transparent 60%);
}

.exit-what {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.76rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.exit--off .exit-what {
  color: var(--text-muted);
}

.exit-note {
  margin: 0;
  font-size: 0.76rem;
  line-height: 1.45;
  color: var(--text-muted);
}

.exit-url {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  overflow-wrap: anywhere;
}

.exit-used {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
  margin: 0;
  font-size: 0.76rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
  min-width: 0;
}

.exit-used-label {
  color: var(--text-secondary);
}

.exit-use-name,
.exit-link--use {
  font-family: var(--font-mono);
}

.exit-link {
  color: var(--accent);
  text-decoration: none;
}

/* Inside a sentence, colour alone doesn't tell a link from the words around it. */
.exit-note .exit-link,
.exit-link:hover {
  text-decoration: underline;
}

.exit-now {
  display: flex;
  flex: 1 1 5.5rem;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.exit-delay {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.exit-load {
  font-family: var(--font-mono);
  font-size: 0.74rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
}

.exit-load--link {
  color: var(--text-secondary);
  text-decoration: none;
}

.exit-load--link:hover {
  color: var(--accent);
  text-decoration: underline;
}

.exit-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin-left: auto;
}

.exit-test:disabled {
  cursor: wait;
}

.exit-error {
  flex: 1 1 100%;
  margin: 0;
  font-size: 0.78rem;
  color: var(--danger);
}

.exit-hint {
  margin: 0;
  font-size: 0.74rem;
  color: var(--text-muted);
}

.exit-wide,
.exit-members {
  flex: 1 1 100%;
}

.exit-members {
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

@container exits (min-width: 44rem) {
  .exit-about {
    flex: 1 1 18rem;
  }

  .exit-now {
    flex: 0 0 11rem;
  }

  .exit-actions {
    justify-content: flex-end;
    min-width: 13rem;
    margin-left: 0;
  }
}

/* A phone's card already insets the list: the rows give back some width. */
@media (max-width: 480px) {
  .exit {
    padding: 12px 8px;
  }
}
</style>
