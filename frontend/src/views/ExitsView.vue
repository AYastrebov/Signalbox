<script setup lang="ts">
// The Exits page (specs/37-exits-and-routing.md): every way traffic leaves this server, once. The
// config's client groups (spec 27, "Stage 3") joined with what the controller says of them
// (spec 19): latency, the selector's switch, traffic now. The page is the live part alone in direct
// mode, where there is no config to read, and while the config hasn't loaded or won't.
// Deleting, disabling or renaming a group in use warns with the entries that name it: shoes refuses
// the change while they do. A rename's warning stays in the form pane beside the hub's refusal.
// Phone: the list, then a full-screen form; desk (≥ 1024 px): list and form side by side. The
// form, drafts, review and row actions are the entries page's (useEntriesPage).
//
// The forms (ajv and the YAML editor included) load when one opens, and ahead of that once the page
// is idle: scripts/check-bundle.mjs fails if this route imports them.
import { computed, nextTick, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import DataCard from '../components/common/DataCard.vue'
import ReviewDialog from '../components/config/ReviewDialog.vue'
import EntryStaleBanner from '../components/config/EntryStaleBanner.vue'
import EntryApplyStatus from '../components/config/EntryApplyStatus.vue'
import { useUseRef, type UseRef } from '../components/config/entry-link'
import ExitList from '../components/exits/ExitList.vue'
import ExitWarning, { type ExitWarningInfo } from '../components/exits/ExitWarning.vue'
import type { ExitItem, ExitsLive } from '../components/exits/ExitRow.vue'
import { exitRows, looseServers, type ExitMember } from '../components/exits/exit-rows'
import { clientGroups, inSelector, usedBy } from '../components/exits/exit-info'
import AdoptDialog from '../components/listeners/AdoptDialog.vue'
import { pemHolds, pemNames } from '../components/certificates/certificate-info'
import { controlNames, namesInUse, rowKey } from '../components/listeners/listener-info'
import { useConnections } from '../composables/streams'
import { useApi } from '../composables/useApi'
import { useConnectionRates } from '../composables/useConnectionRates'
import type { EntryAction } from '../composables/useEntriesPage'
import { useEntriesPage } from '../composables/useEntriesPage'
import { useLatestGeneration } from '../composables/useLatestGeneration'
import { useMediaQuery } from '../composables/useMediaQuery'
import { useProxies } from '../composables/useProxies'
import { getAppMode } from '../lib/app-mode'
import { shoesTrouble } from '../lib/hub-health'
import { lazyForm, whenIdle } from '../lib/lazy-form'
import { useSessionStore } from '../stores/session'
import { useSettingsStore } from '../stores/settings'
import type { Message } from '../forms/wireguard-conf'
import { isGroup, type GroupProxy, type Rule } from '../types/api'
import type { EntryRow } from '../types/hub'
import { defaultDirects, directRoutes } from '../utils/direct-routes'
import { loadByProxy, memberLoad } from '../utils/proxyLoad'

type Obj = Record<string, unknown>

const loadForm = () => import('../components/forms/EntryForm.vue')
const loadAdd = () => import('../components/exits/AddExitDialog.vue')
const EntryForm = lazyForm(loadForm)
const AddExitDialog = lazyForm(loadAdd)

const { t } = useI18n()
const route = useRoute()
const session = useSessionStore()
const settings = useSettingsStore()
const desk = useMediaQuery('(min-width: 1024px)')
/** There is a config, and this hub's forms write it. */
const forms = getAppMode() === 'hub' && session.features.includes('forms-exits')

const { proxies: lastProxies, error: liveError, testing, results, groupErrors, switching, load: loadProxies, select, test, testGroup, testAll, testingAll } = useProxies()
const { state: frame } = useConnections()
const rates = useConnectionRates(frame)

const {
  entries,
  schema,
  reloadAll,
  loadLive,
  allRows,
  rows,
  labelOf,
  editing,
  formValue,
  formKey,
  stale,
  refused,
  draftRestored,
  editedName,
  openNew: openEntry,
  closeForm,
  discard,
  newDraft,
  resumeNew,
  discardNew,
  conflict,
  conflictNames,
  useConflictDraft,
  dropConflictDraft,
  review,
  status,
  unchanged,
  dismissStatus,
  pending,
  impact,
  refusal,
  adoptInfo,
  busy,
  confirm,
  save,
  rowAction,
  hasDraft,
} = useEntriesPage({ page: 'exits', kinds: ['client_group'], noun: () => t('exits.noun'), label: labelFor, enabled: forms })

if (forms) whenIdle(() => Promise.all([loadForm(), loadAdd(), import('../components/config/change-yaml')]))

/** A group's label everywhere: its name, else `#<id>` or its position. */
function labelFor(r: EntryRow): string {
  const name = r.entry?.client_group
  if (typeof name === 'string' && name) return name
  return r.source === 'panel' ? `#${r.id}` : r.name ?? `#${r.index + 1}`
}

// ── What the controller says ──
/** Nothing while shoes is down: the line above every page says so, and an old latency would mislead. */
const down = computed(() => shoesTrouble.value === 'down')
const proxies = computed(() => (down.value ? null : lastProxies.value))
const defaults = computed(() => defaultDirects(proxies.value ?? {}))
const open = computed(() => (down.value ? [] : (frame.value?.connections ?? [])))
const loads = computed(() => loadByProxy(open.value, rates.value))
const memberLoads = computed(() => new Map(Object.values(proxies.value ?? {}).filter(isGroup).map((g) => [g.name, memberLoad(open.value, rates.value, g.name)] as const)))

/** The config's rows, or null where there are none to read. */
const configRows = computed(() => (entries.view.value ? allRows.value : null))

// The rules say which listeners go straight out, and who names a server itself. Read again whenever
// they may have changed; a failed read leaves the rows without their users.
const { fetchRules } = useApi()
const rules = shallowRef<Rule[]>([])
const generation = useLatestGeneration(frame)
const names = computed(() => Object.keys(proxies.value ?? {}).sort().join('\n'))
watch(
  [names, generation, configRows],
  async () => {
    if (!names.value) return
    try {
      rules.value = await fetchRules()
    } catch {
      // Not fatal: the exits still show.
    }
  },
  { immediate: true },
)
// After an apply, what shoes runs has changed too.
watch(configRows, () => void loadProxies())

// ── The list ──
const adoptable = computed(() => session.features.includes('forms-adopt'))
const panelRows = computed(() => rows.value.filter((r) => r.source === 'panel'))
const groups = computed(() => clientGroups(allRows.value))

// shoes' group types (groups.rs:217-233); an unknown one shows as written.
const TYPE_KEYS: Record<string, string> = { 'round-robin': 'exits.type.roundRobin', selector: 'exits.type.selector', 'url-test': 'exits.type.urlTest' }
const typeLabel = (type: string) => (TYPE_KEYS[type] ? t(TYPE_KEYS[type]) : type)

const refOf = useUseRef()
const usesOf = (name: string): UseRef[] => usedBy(allRows.value, name).map(refOf)

type Use = ExitItem['usedBy'][number]
/** A listener by the controller's name: its entry where the config has it. */
const listenersByName = computed(() => {
  const keys = new Map([...controlNames(allRows.value)].map(([key, name]) => [name, key]))
  const byKey = new Map(allRows.value.map((r) => [rowKey(r), r]))
  return new Map([...keys].flatMap(([name, key]) => (byKey.has(key) ? [[name, byKey.get(key)!] as const] : [])))
})
function listenerUse(name: string): Use {
  const row = listenersByName.value.get(name)
  return row ? refOf(row) : { key: `listener:${name}`, text: t('exits.usedBy.server', { name }), to: null }
}
/** Who uses an exit by what runs, where the config can't say: the groups that hold it and the listeners whose rules name it. */
function liveUses(name: string): Use[] {
  const holders = Object.values(proxies.value ?? {}).filter((p): p is GroupProxy => isGroup(p) && p.all.includes(name))
  // `chain[a -> b]`, `routes[a | b]`: a rule's way out may name several.
  const inbounds = rules.value.filter((r) => r.proxy.split(/ -> | \| |[[\]]/).includes(name)).flatMap((r) => r.shoes?.inbound ?? [])
  return [...holders.map((g) => ({ key: `group:${g.name}`, text: t('exits.usedBy.clientGroup', { name: g.name }), to: { hash: `#proxy-${encodeURIComponent(g.name)}` } })), ...[...new Set(inbounds)].map(listenerUse)]
}

/** An entry the hub couldn't read may name anything. */
const readable = computed(() => !!configRows.value && allRows.value.every((r) => r.entry))

const exits = computed(() => exitRows(configRows.value, proxies.value))
const loose = computed(() => looseServers(configRows.value, proxies.value))
const about = (m: ExitMember) => [m.what, m.address].filter(Boolean).join(' · ')
const isName = (n: string | null | undefined): n is string => !!n

/** One server's group and the server share their tests, so either's latency is both's. */
const namesOf = (name: string, server: ExitMember | null) => [...new Set([server?.control, name])].filter(isName)
const exitsByName = computed(() => new Map(exits.value.map((e) => [e.name, { about: e.server ? about(e.server) : typeLabel(e.type), names: e.live ? namesOf(e.name, e.server) : [] }])))

const nothing = { row: null, live: null, typeLabel: null, members: [], anchors: new Map<string, string>(), unused: false, canUp: false, canDown: false }

const thisServer = computed<ExitItem>(() => {
  let count = 0
  let rate = 0
  // DIRECT and every listener's default route are one way out.
  for (const name of ['DIRECT', ...defaults.value]) {
    const l = loads.value.get(name)
    count += l?.count ?? 0
    rate += l?.rate ?? 0
  }
  return {
    ...nothing,
    key: 'direct',
    anchor: 'proxy-DIRECT',
    label: t('common.exit.direct'),
    named: false,
    server: null,
    note: t('exits.serverNote'),
    names: ['DIRECT'],
    load: count ? { count, rate } : undefined,
    connections: { name: 'connections', query: { exit: 'DIRECT' } },
    usedBy: proxies.value ? directRoutes(rules.value, defaults.value).listeners.map(listenerUse) : [],
  }
})

const items = computed<ExitItem[]>(() => {
  // A link to a server leads to the first row that holds it, unless an exit has that name.
  const taken = new Set(exits.value.map((e) => e.name))
  return exits.value.map((e) => {
    const at = e.row ? panelRows.value.indexOf(e.row) : -1
    const label = e.row ? labelFor(e.row) : e.name
    const anchors = new Map<string, string>()
    for (const m of e.members) {
      if (!m.control || m.exit || m.control === 'DIRECT' || taken.has(m.control)) continue
      taken.add(m.control)
      anchors.set(m.key, `proxy-${m.control}`)
    }
    const uses: Use[] = !e.name ? [] : configRows.value ? usesOf(e.name) : liveUses(e.name)
    return {
      key: e.key,
      anchor: `proxy-${e.name || e.key}`,
      anchors,
      label,
      named: e.name !== '',
      row: e.row,
      live: e.live,
      typeLabel: e.server ? null : typeLabel(e.type),
      server: e.server,
      members: e.members,
      names: e.live ? (e.server ? namesOf(e.name, e.server) : [e.name]) : [],
      load: e.live ? loads.value.get(e.name) : undefined,
      connections: { name: 'connections', query: { group: e.name } },
      usedBy: uses,
      unused: readable.value && !!e.row && e.row.enabled !== false && !uses.length,
      draft: !!e.row && hasDraft(e.row),
      canUp: at > 0,
      canDown: at >= 0 && at < panelRows.value.length - 1,
    }
  })
})

/** Servers a rule names itself: the controller's, with the entry they're written in. */
const inline = computed<ExitItem[]>(() =>
  loose.value.map((s) => ({
    ...nothing,
    key: s.key,
    anchor: `proxy-${s.control}`,
    label: s.control,
    named: true,
    server: s,
    names: [s.control],
    load: loads.value.get(s.control),
    connections: { name: 'connections', query: { exit: s.control } },
    usedBy: s.owner ? [refOf(s.owner)] : liveUses(s.control),
  })),
)

const cacheRow = computed(() => allRows.value.find((r) => r.kind === 'cache_file' && r.enabled !== false))
const live = computed<ExitsLive>(() => ({
  proxies: proxies.value,
  memberLoads: memberLoads.value,
  testing: testing.value,
  results: results.value,
  errors: groupErrors.value,
  switching: switching.value,
  exits: exitsByName.value,
  kept: readable.value ? !!cacheRow.value : null,
  cacheLink: session.features.includes('forms-global') ? { name: 'global' } : null,
}))

/** A URL test is tested on its own address, as shoes does; anything else on the one in Settings. */
const urlOf = (g: GroupProxy | null) => (g?.type === 'URLTest' && g.testUrl ? g.testUrl : settings.probeUrl)
function testItem(item: ExitItem) {
  if (item.typeLabel && item.live) void testGroup(item.live.name, urlOf(item.live))
  else if (item.names.length) void test(item.names[0], settings.probeUrl)
}

const loaded = computed(() => !!proxies.value || !!entries.view.value)
const listError = computed(() => (forms ? entries.error.value : null))

// ── Links that arrive: `/exits#proxy-<name>`, and `/proxies#proxy-<name>` from before ──
const arrived = shallowRef<string | null>(null)
watch(
  // The config's rows come after the live ones, and move them.
  [() => route.hash, () => (!!proxies.value || !!liveError.value || down.value) && (!forms || !!entries.view.value || !!entries.error.value)],
  async ([hash, ready]) => {
    if (!ready) return
    arrived.value = null
    if (!hash.startsWith('#proxy-')) return
    let name: string
    try {
      name = decodeURIComponent(hash.slice('#proxy-'.length))
    } catch {
      return
    }
    if (defaults.value.has(name)) name = 'DIRECT'
    const anchor = `proxy-${name}`
    arrived.value = [thisServer.value, ...items.value, ...inline.value].find((i) => i.anchor === anchor || [...i.anchors.values()].includes(anchor))?.key ?? null
    await nextTick()
    document.getElementById(anchor)?.scrollIntoView?.({ block: 'start' })
  },
  { immediate: true },
)

// ── Warnings: a group in use, before it's deleted, disabled or renamed ──
// A row action's shows in the review dialog. A rename's shows in the form pane, since the hub's
// check refuses a rename while other entries name the group and the dialog never opens then.
const rowWarning = shallowRef<ExitWarningInfo | null>(null)
const renameWarning = shallowRef<ExitWarningInfo | null>(null)
const reviewWarning = computed(() => (pending.value?.kind === 'form' ? renameWarning.value : rowWarning.value))
// Another entry opened in the form: its own save decides.
watch(formKey, () => (renameWarning.value = null))

function onRowAction(action: EntryAction, item: ExitItem) {
  const row = item.row
  if (!row) return
  rowWarning.value = null
  const off = action === 'toggle' && row.enabled !== false
  const uses = item.named ? usesOf(item.label) : []
  if ((action === 'delete' || off) && uses.length) {
    rowWarning.value = {
      text: t(action === 'delete' ? 'exits.warn.delete' : 'exits.warn.disable', { name: item.label }),
      uses,
      selector: false,
      ack: t('config.review.inUseAck', { name: item.label, n: uses.length }, uses.length),
    }
  }
  void rowAction(action, { row, label: item.label, named: item.named })
}

function onSave() {
  renameWarning.value = null
  const original = editing.value?.original
  const before = original?.client_group
  const after = editedName.value
  if (original && typeof before === 'string' && before && after && after !== before) {
    const uses = usesOf(before)
    const selector = inSelector(groups.value, before, original)
    if (uses.length || selector) renameWarning.value = { text: uses.length ? t('exits.warn.rename', { before, after }) : '', uses, selector }
  }
  void save()
}

// ── The form ──
const existingNames = computed(() => namesInUse(allRows.value, editing.value?.key))
/** Every other group, from every source: the form's reference picker and its checks. */
const formGroups = computed(() => clientGroups(allRows.value.filter((r) => rowKey(r) !== editing.value?.key)))
/** Every PEM's name from every source: offered in a client's mTLS certificate and key. */
const formPems = computed(() => pemNames(allRows.value))
const formPemHolds = computed(() => pemHolds(allRows.value))
const formTitle = computed(() =>
  editing.value?.id === null ? t('exits.form.new') : t('exits.form.edit', { name: editedName.value ?? labelOf(editing.value?.key ?? '') }),
)

// ── Add ──
const addOpen = shallowRef(false)
/** The dialog loads with the first Add. */
const addUsed = shallowRef(false)
const addButton = shallowRef<HTMLButtonElement | null>(null)

function openAdd() {
  addUsed.value = true
  addOpen.value = true
}
function openNew(entry: Obj, notes?: Message[]) {
  addOpen.value = false
  openEntry(entry, { certificate: false, kind: 'client_group', notes }, addButton.value)
}

const showList = computed(() => desk.value || !editing.value)
</script>

<template>
  <div class="exits-view">
    <!-- Always in the page, so the announcement is heard when the text changes. -->
    <p class="sr-live" role="status" aria-live="polite">{{ editing && draftRestored ? t('listeners.form.draftRestored') : '' }}</p>
    <header class="page-header">
      <div>
        <h1 class="page-title">{{ t('exits.title') }}</h1>
        <p class="page-subtitle">{{ t('exits.subtitle') }}</p>
      </div>
    </header>

    <EntryApplyStatus :outcome="status" :unchanged="unchanged" @dismiss="dismissStatus" />

    <p v-if="listError" class="error-banner" role="alert" data-test="config-error">{{ t(proxies ? 'exits.loadError' : 'exits.loadErrorAlone', { message: listError.message }) }}</p>
    <p v-if="liveError && !down" class="error-banner" role="alert" data-test="live-error">{{ t('exits.liveError', { message: liveError }) }}</p>

    <div class="exits-grid" :class="{ 'exits-grid--split': desk && editing }">
      <DataCard v-show="showList" ref="listCard" class="list-card" :title="t('exits.listLabel')">
        <template #header-actions>
          <div class="list-actions">
            <button type="button" class="ui-btn ui-btn--small" :disabled="!proxies || testingAll" data-test="test-all" @click="testAll(settings.probeUrl)">
              {{ testingAll ? t('exits.testingAll') : t('exits.testAll') }}
            </button>
            <button v-if="forms" ref="addButton" type="button" class="ui-btn ui-btn--tinted ui-btn--small" :disabled="!schema" data-test="add-exit" @click="openAdd">
              {{ t('exits.add') }}
            </button>
          </div>
        </template>
        <div v-if="newDraft && editing?.id !== null" class="draft-note" data-test="new-draft">
          <p class="draft-text">{{ t('exits.draft.found') }}</p>
          <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="!schema" @click="resumeNew">{{ t('exits.draft.resume') }}</button>
          <button type="button" class="ui-btn ui-btn--small ui-btn--danger" @click="discardNew">{{ t('exits.draft.discard') }}</button>
        </div>
        <p v-if="!loaded && !down" class="list-empty" data-test="exits-loading">{{ liveError ? '' : t('common.loading') }}</p>
        <ExitList
          v-else
          :items="[thisServer, ...items]"
          :inline="inline"
          :live="live"
          :selected="editing?.key ?? null"
          :arrived="arrived"
          :adoptable="adoptable"
          :busy="busy || !schema"
          @action="onRowAction"
          @select="(item, member) => item.live && select(item.live.name, member)"
          @test="testItem"
          @test-member="(item, member) => test(member, urlOf(item.live))"
        />
        <div v-if="loaded && !items.length && !inline.length" class="list-empty" data-test="exits-empty">
          <p>{{ t('exits.empty') }}</p>
          <p>{{ t(forms ? 'exits.emptyHub' : 'exits.emptyDirect') }}</p>
        </div>
      </DataCard>

      <section v-if="editing && schema" class="form-pane" aria-labelledby="exit-form-title" data-test="exit-form">
        <div class="form-head">
          <h2 id="exit-form-title" ref="formHeading" class="form-title" tabindex="-1">{{ formTitle }}</h2>
          <div class="form-actions">
            <button type="button" class="ui-btn" data-test="form-close" @click="closeForm">{{ t('listeners.form.close') }}</button>
            <button type="button" class="ui-btn ui-btn--danger" data-test="form-discard" @click="discard">{{ t('listeners.form.discard') }}</button>
            <button ref="formSave" type="button" class="ui-btn ui-btn--tinted" :disabled="busy || !!conflict" data-test="form-save" @click="onSave">{{ t('listeners.form.save') }}</button>
          </div>
        </div>

        <EntryStaleBanner v-if="stale" :live="stale.live" :row-changed="stale.rowChanged" @reload="reloadAll" />
        <div v-if="refused.length" class="form-banner form-banner--danger" role="alert" data-test="form-refused">
          <p>{{ t('listeners.form.refused') }}</p>
          <ul class="form-refused">
            <li v-for="(m, i) in refused" :key="i">{{ m }}</li>
          </ul>
        </div>
        <ExitWarning v-if="renameWarning" :warning="renameWarning" data-test="form-rename-warning" />
        <p v-if="draftRestored" class="form-banner" data-test="form-draft">{{ t('listeners.form.draftRestored') }}</p>
        <div v-if="conflict" id="exit-draft-conflict" class="form-banner form-banner--warn" role="alert" data-test="form-draft-conflict">
          <span>{{ t('listeners.form.draftConflict', conflictNames ?? { draft: '', current: '' }) }} {{ t('listeners.form.draftChoose') }}</span>
          <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" data-test="use-draft" @click="useConflictDraft">{{ t('listeners.form.useDraft') }}</button>
          <button type="button" class="ui-btn ui-btn--small ui-btn--danger" data-test="drop-draft" @click="dropConflictDraft">{{ t('listeners.form.dropDraft') }}</button>
        </div>
        <div v-if="editing.notes?.length" class="form-banner form-notes" data-test="form-import-notes">
          <p v-for="n in editing.notes" :key="n.key">{{ t(n.key, n.params ?? {}) }}</p>
        </div>

        <div
          data-test="form-body"
          :inert="conflict ? true : undefined"
          :aria-describedby="conflict ? 'exit-draft-conflict' : undefined"
          :class="{ 'form-body--held': conflict }"
        >
          <EntryForm
            :key="formKey"
            ref="form"
            v-model="formValue"
            :schema="schema"
            side="client"
            kind="client_group"
            :existing-names="existingNames"
            :used-ports="[]"
            :client-groups="formGroups"
            :pems="formPems"
            :pem-holds="formPemHolds"
            :fresh="editing.fresh"
          />
        </div>
        <!-- A long form's end: Save again, so it isn't a scroll back to the top away. -->
        <div class="form-foot">
          <button type="button" class="ui-btn ui-btn--tinted" :disabled="busy || !!conflict" data-test="form-save-end" @click="onSave">{{ t('listeners.form.save') }}</button>
        </div>
      </section>
    </div>

    <AddExitDialog v-if="addUsed" :open="addOpen" :groups="[...groups.keys()]" :existing-names="namesInUse(allRows)" @create="openNew" @close="addOpen = false" />

    <!-- Both stay mounted: a dialog mounted already open never runs showModal. -->
    <AdoptDialog
      :open="review.open.value && pending?.kind === 'adopt'"
      :title="pending?.title ?? ''"
      :base="pending?.base ?? ''"
      :next="pending?.next ?? ''"
      :phase="review.phase.value"
      :outcome="review.outcome.value"
      :error="review.error.value"
      :error-kind="review.errorKind.value"
      :first="adoptInfo.first"
      :comments="adoptInfo.comments"
      :rename="adoptInfo.rename"
      @confirm="confirm"
      @close="review.close()"
      @load-live="loadLive"
    />
    <ReviewDialog
      :open="review.open.value && pending?.kind !== 'adopt'"
      file="panel"
      :title="pending?.title ?? null"
      :base="pending?.base ?? ''"
      :next="pending?.next ?? ''"
      :summary="pending?.summary ?? null"
      :impact="impact"
      :refusal="refusal"
      :acknowledge="pending?.kind === 'form' ? null : (reviewWarning?.ack ?? null)"
      mode="apply"
      :phase="review.phase.value"
      :outcome="review.outcome.value"
      :error="review.error.value"
      :error-kind="review.errorKind.value"
      @confirm="confirm"
      @close="review.close()"
      @load-live="loadLive"
    >
      <template #notes>
        <ExitWarning v-if="reviewWarning" :warning="reviewWarning" />
      </template>
    </ReviewDialog>
  </div>
</template>

<style scoped>
.exits-view {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.sr-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.exits-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  align-items: start;
  min-width: 0;
}

.exits-grid--split {
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
}

.list-card {
  min-width: 0;
}

.list-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

.list-empty {
  max-width: 70ch;
  margin: 0;
  padding: 12px 14px;
  font-size: 0.85rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.list-empty p {
  margin: 0;
}

.draft-note {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.draft-text {
  flex: 1 1 12rem;
  margin: 0;
  font-size: 0.82rem;
  color: var(--text-secondary);
}

.form-pane {
  --btn-bg: var(--bg-elevated);
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  padding: 18px 24px 24px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow-card);
}

.form-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.form-title {
  font-size: 1rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.form-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.form-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-size: 0.82rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.form-notes {
  flex-direction: column;
  align-items: stretch;
}

.form-banner--warn {
  border-color: var(--warning);
  color: var(--text-primary);
}

.form-banner--danger {
  flex-direction: column;
  align-items: stretch;
  background: var(--danger-tint);
  border-color: var(--danger-border);
  color: var(--danger);
}

.form-foot {
  display: flex;
  justify-content: flex-end;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}

.form-body--held {
  opacity: 0.6;
}

.form-refused {
  margin: 0;
  padding-left: 1.1rem;
  overflow-wrap: anywhere;
}

@media (max-width: 480px) {
  .form-pane {
    padding: 12px;
  }
}
</style>
