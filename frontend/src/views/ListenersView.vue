<script setup lang="ts">
// The Listeners page (specs/27-protocol-forms.md, "Pages"): every server entry and TUN from
// all three sources, the form for panel rows, presets, Adopt and Edit as YAML. Every change
// goes through the review dialog and the hub's pipeline. Phone: the list, then a full-screen
// form; desk (≥ 1024 px): list and form side by side. The form, drafts, review and row actions
// are the entries page's (useEntriesPage); the listener parts (ports, presets, TUN devices,
// connections) are here.
//
// This route is lazy, and with it the forms (ajv included).
import { computed, defineAsyncComponent, nextTick, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import DataCard from '../components/common/DataCard.vue'
import ReviewDialog from '../components/config/ReviewDialog.vue'
import EntryStaleBanner from '../components/config/EntryStaleBanner.vue'
import EntryApplyStatus from '../components/config/EntryApplyStatus.vue'
import { clientGroups } from '../components/exits/exit-info'
import EntryForm from '../components/forms/EntryForm.vue'
import AddListenerDialog, { type AddedFrom } from '../components/listeners/AddListenerDialog.vue'
import AdoptDialog from '../components/listeners/AdoptDialog.vue'
import { certificateSources, pemHolds, pemNames } from '../components/certificates/certificate-info'
import { hasPaths, sharedBy } from '../forms/user-sharing'
import ListenerUsersDialog from '../components/listeners/ListenerUsersDialog.vue'
import ListenerList from '../components/listeners/ListenerList.vue'
import type { NewClient } from '../components/listeners/ClientsDialog.vue'
import type { ListenerAction, ListenerItem } from '../components/listeners/ListenerRow.vue'
import { useLabel,
  addressText,
  controlNames,
  entriesByName,
  globalDefaultDns,
  layers,
  mayBeSelfSigned,
  namesInUse,
  networksInUse,
  portsInUse,
  rangesInUse,
  renderOrder,
  rowKey,
  ruleGroupsByName,
} from '../components/listeners/listener-info'
import { useConnections } from '../composables/streams'
import { useEntriesPage } from '../composables/useEntriesPage'
import { useListenerSharing } from '../composables/useListenerSharing'
import { useMediaQuery } from '../composables/useMediaQuery'
import { quickFor } from '../forms/quick'
import type { Generators } from '../forms/registry'
import { clientsNeedingConfigs, isWireguardListener, withoutClient } from '../forms/wireguard-clients'
import { isPolicyGroup } from '../forms/routing-rules'
import { useSessionStore } from '../stores/session'
import type { EntryRow } from '../types/hub'

type Obj = Record<string, unknown>

const { t } = useI18n()
const session = useSessionStore()
const desk = useMediaQuery('(min-width: 1024px)')
const { state: frame } = useConnections()

const {
  entries,
  schema,
  reloadAll,
  loadLive,
  allRows: rows,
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
  added,
  unchanged,
  dismissStatus,
  pending,
  impact,
  refusal,
  certificates: outOfDate,
  adoptInfo,
  busy,
  ask,
  rowImpact,
  managed,
  sides,
  confirm,
  save,
  rowAction,
  hasDraft,
} = useEntriesPage({ page: 'listeners', kinds: ['server', 'tun'], noun: (kind) => kind, label: labelFor })

const generators: Generators = { generate: entries.generate }

// ── The list ──
const names = computed(() => controlNames(rows.value))
const adoptable = computed(() => session.features.includes('forms-adopt'))
/** The hub takes TUN entries in its forms (stage 2). */
const tunForms = computed(() => session.features.includes('forms-server-all'))
const panelRows = computed(() => rows.value.filter((r) => r.source === 'panel'))

// ── Share (spec 29) ──
// The dialog and its QR encoder load on the first Share, in a chunk of their own.
const ShareDialog = defineAsyncComponent(() => import('../components/listeners/ShareDialog.vue'))
/** The hub makes share links. */
const shareable = computed(() => session.features.includes('share-links'))
const sharing = shallowRef<ListenerItem | null>(null)
const shareUsed = shallowRef(false)
let shareOpener: HTMLElement | null = null
function onRowAction(action: ListenerAction, item: ListenerItem) {
  // A menu has closed and focused its button by now: focus goes back there.
  if (action === 'share') openShare(item, null, focused())
  else if (action === 'clients') openClients(item)
  else if (action === 'users') userSharing.of.value = item.key
  else return rowAction(action, item)
}
const focused = () => (document.activeElement instanceof HTMLElement ? document.activeElement : null)
/** The WireGuard client whose config the dialog shows; null for the listener's links. */
const shareClient = shallowRef<{ key: string; name: string } | null>(null)
function openShare(item: ListenerItem, client: { key: string; name: string } | null, from: HTMLElement | null) {
  shareOpener = from
  shareClient.value = client
  shareUsed.value = true
  sharing.value = item
}
const shareTarget = computed(() => {
  const row = sharing.value?.row
  if (!row) return null
  return row.source === 'panel' && typeof row.id === 'number' ? { id: row.id } : { index: row.index }
})
function closeShare() {
  sharing.value = null
  void nextTick(() => shareOpener?.focus())
}

// ── Clients of a WireGuard listener (spec 32) ──
const ClientsDialog = defineAsyncComponent(() => import('../components/listeners/ClientsDialog.vue'))
const hasClients = computed(() => session.features.includes('wireguard-clients'))
const clientsOf = shallowRef<ListenerItem | null>(null)
const clientsUsed = shallowRef(false)
let clientsOpener: HTMLElement | null = null
function openClients(item: ListenerItem) {
  clientsOpener = focused()
  clientsUsed.value = true
  clientsOf.value = item
}
function closeClients() {
  clientsOf.value = null
  void nextTick(() => clientsOpener?.focus())
}

/** Reviews the open listener with one client more or fewer. */
async function reviewClients(what: 'addClient' | 'removeClient', client: string, change: (entry: Obj) => Obj, done?: (item: ListenerItem) => void) {
  const item = clientsOf.value
  const id = item?.row.id
  if (!item?.row.entry || id === undefined) return
  const entry = change(item.row.entry)
  const from = clientsOpener
  closeClients()
  const found = await rowImpact(id, entry, item.row.enabled !== false)
  const before = managed.value
  // The hub writes its own messages in English, and this one beside them.
  const message = what === 'addClient' ? `Add client ${client} to ${item.label}` : `Remove client ${client} from ${item.label}`
  ask(
    {
      kind: 'row',
      title: t(`listeners.review.${what}`, { client, name: item.label }),
      ...(await sides(before, before.map((m) => (m.id === id ? { ...m, entry } : m)))),
      run: (typed) => entries.replace(id, entry, { message: typed || message }),
      done: () => {
        // An open form holds the listener as it was, and saving it would undo this.
        if (editing.value?.id === id) closeForm()
        done?.(item)
      },
    },
    found,
    from,
  )
}
const addClient = (c: NewClient) =>
  reviewClients('addClient', c.name, () => c.entry, (item) => {
    if (c.config && item.row.enabled !== false) openShare(item, { key: c.key, name: c.name }, clientsOpener)
  })
const removeClient = (c: { key: string; name: string }) => reviewClients('removeClient', c.name, (entry) => withoutClient(entry, c.key))
function disableListener() {
  const item = clientsOf.value
  closeClients()
  if (item) void nextTick(() => rowAction('toggle', item))
}

// ── Sharing a listener with users (spec 31) ──
const hasUsers = computed(() => session.features.includes('users'))
const userSharing = useListenerSharing({
  entries,
  rows: () => rows.value,
  reload: reloadAll,
  applied(id, res) {
    if (res.result) status.value = res
    // An open form holds the listener as it was, and saving it would undo this.
    if (editing.value?.id === id) closeForm()
  },
})
const applySharing = userSharing.apply
const usersItem = computed(() => items.value.find((i) => i.key === userSharing.of.value) ?? null)
async function makeUser(key: string): Promise<string | null> {
  const item = clientsOf.value
  if (!item) return null
  const refused = await applySharing(item, { shared: true, clients: [key] })
  // The open dialog adds clients to the listener as it is now.
  if (clientsOf.value === item) clientsOf.value = items.value.find((i) => i.key === item.key) ?? null
  return refused
}

const connectionsByName = computed(() => {
  const out = new Map<string, number>()
  for (const c of frame.value?.connections ?? []) out.set(c.metadata.inboundName, (out.get(c.metadata.inboundName) ?? 0) + 1)
  return out
})

/**
 * One label for a row everywhere, as the other pages name it (`useLabel`): its `name`, or for an
 * unnamed listener where it listens and its layers (`0.0.0.0:443 · Trojan · TLS`), not the
 * controller's internal `inbound-N`. A row JSON can't hold keeps its position.
 */
function labelFor(r: EntryRow): string {
  if (!r.entry) return r.source === 'panel' ? `#${r.id}` : `#${r.index + 1}`
  return useLabel(r)
}

const items = computed<ListenerItem[]>(() =>
  renderOrder(rows.value)
    .filter((r) => r.kind === 'server' || r.kind === 'tun' || r.kind === 'unknown')
    .map((r) => {
      const key = rowKey(r)
      const label = labelFor(r)
      const at = panelRows.value.indexOf(r)
      return {
        key,
        row: r,
        draft: hasDraft(r),
        label,
        named: typeof r.entry?.name === 'string' && r.entry.name !== '',
        controlName: names.value.get(key),
        layers: layers(r.entry),
        address: addressText(r.entry),
        // The controller counts connections by its own name for the listener.
        connections: connectionsByName.value.get(names.value.get(key) ?? '') ?? 0,
        canUp: at > 0,
        canDown: at >= 0 && at < panelRows.value.length - 1,
      }
    }),
)

// ── The form ──
const existingNames = computed(() => namesInUse(rows.value, editing.value?.key))
const usedPorts = computed(() => portsInUse(rows.value, editing.value?.key))
/** For a new listener: every port and range in use, the controller's included. */
const allRanges = computed(() => rangesInUse(rows.value))
/**
 * Every rule group and rule-set group (one namespace) and every DNS group from every source: what
 * the routing and DNS choices can name, and what a listener's `rules` is checked against.
 */
const ruleGroupEntries = computed(() => ruleGroupsByName(rows.value))
/** The policy groups among them, for the Add dialog: the same set the form's routing choice offers. */
const ruleGroups = computed(() => [...ruleGroupEntries.value].flatMap(([name, g]) => (isPolicyGroup(g) ? [name] : [])))
const dnsGroupEntries = computed(() => entriesByName(rows.value, 'dns_group'))
const defaultDns = computed(() => globalDefaultDns(rows.value))
/** Every client group from every source: what a listener's exit or chain can name. */
const exitGroups = computed(() => clientGroups(rows.value))
const exitNames = computed(() => [...exitGroups.value.keys()])
/** Every certificate source and PEM from every source: what a TLS or QUIC identity can name. */
const certSources = computed(() => certificateSources(rows.value))
const pems = computed(() => pemNames(rows.value))
const pemKinds = computed(() => pemHolds(rows.value))
const tunDevices = computed(() => rows.value.flatMap((r) => (r.kind === 'tun' && typeof r.entry?.device_name === 'string' ? [r.entry.device_name] : [])))
const formTitle = computed(() =>
  editing.value?.id === null ? t('listeners.form.new') : t('listeners.form.edit', { name: editedName.value ?? labelOf(editing.value?.key ?? '') }),
)

const editedRow = computed(() => rows.value.find((r) => r.source === 'panel' && r.id === editing.value?.id))
/** How many clients of the WireGuard listener being saved need a new config. */
const newConfigs = computed(() => {
  const e = editing.value
  return pending.value?.kind === 'form' && e?.original ? clientsNeedingConfigs(e.original, formValue.value, editedRow.value?.users) : 0
})

// ── After a new listener (spec 35): what it's for is one click from the status line ──
const nextStep = computed(() => {
  if (added.value !== 'server') return null
  // The newest panel row is the one just added.
  const row = rows.value.filter((r) => r.source === 'panel' && typeof r.id === 'number').sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0]
  const item = row && items.value.find((i) => i.key === rowKey(row))
  if (!item) return null
  // As the row offers them (ListenerRow): Clients for a WireGuard listener, otherwise its link.
  const clients = hasClients.value && isWireguardListener(row.entry)
  return {
    item,
    text: t('listeners.added.running', { name: item.label, address: item.address }),
    clients,
    share: shareable.value && !clients && !row.user_ports && !hasPaths(row),
    users: hasUsers.value && row.users === undefined && !!sharedBy(row.entry),
  }
})

// ── Add ──
const addOpen = shallowRef(false)
const addButton = shallowRef<HTMLButtonElement | null>(null)

/** Every field, not the short form (spec 35): the operator's choice for the entry that's open. */
const fullForm = shallowRef(false)
/** What the open listener's short form asks: its preset's fields, or what `quickFor` reads off one that's already there. */
const quick = computed(() => {
  const e = editing.value
  return e?.quick ?? (e?.kind === 'server' && e.original ? quickFor(e.original) : null)
})
// Each entry opens short, but for a draft: it may have changed what the short form doesn't show.
watch([editing, draftRestored], () => (fullForm.value = draftRestored.value))

function openNew(entry: Obj, from: AddedFrom) {
  addOpen.value = false
  openEntry(entry, from, addButton.value)
}

/** The list has no room for a listener's every button in one line: below a desk's width, and beside the form. */
const narrowList = computed(() => !desk.value || !!editing.value)

const showList = computed(() => desk.value || !editing.value)
</script>

<template>
  <div class="listeners-view">
    <!-- Always in the page, so the announcement is heard when the text changes. -->
    <p class="sr-live" role="status" aria-live="polite">{{ editing && draftRestored ? t('listeners.form.draftRestored') : '' }}</p>
    <header class="page-header">
      <div>
        <h1 class="page-title">{{ t('listeners.title') }}</h1>
        <p class="page-subtitle">{{ t('listeners.subtitle') }}</p>
      </div>
    </header>

    <EntryApplyStatus :outcome="status" :unchanged="unchanged" :message="nextStep?.text" @dismiss="dismissStatus">
      <!-- A slot only when there's something to offer, so the line has no empty row of buttons. -->
      <template v-if="nextStep && (nextStep.clients || nextStep.share || nextStep.users)" #default>
        <button v-if="nextStep.clients" type="button" class="ui-btn ui-btn--small ui-btn--tinted" data-test="next-clients" @click="onRowAction('clients', nextStep.item)">{{ t('listeners.added.clients') }}</button>
        <button v-if="nextStep.share" type="button" class="ui-btn ui-btn--small ui-btn--tinted" data-test="next-share" @click="onRowAction('share', nextStep.item)">{{ t('listeners.actions.share') }}</button>
        <button v-if="nextStep.users" type="button" class="ui-btn ui-btn--small" data-test="next-users" @click="onRowAction('users', nextStep.item)">{{ t('listeners.actions.shareUsers') }}</button>
      </template>
    </EntryApplyStatus>

    <p v-if="entries.error.value" class="error-banner" role="alert">{{ t('listeners.loadError', { message: entries.error.value.message }) }}</p>

    <div class="listeners-grid" :class="{ 'listeners-grid--split': desk && editing }">
      <DataCard v-show="showList" ref="listCard" class="list-card" :title="t('listeners.listLabel')">
        <template #header-actions>
          <button ref="addButton" type="button" class="ui-btn ui-btn--tinted ui-btn--small" :disabled="!schema" data-test="add-listener" @click="addOpen = true">
            {{ t('listeners.add') }}
          </button>
        </template>
        <div v-if="newDraft && editing?.id !== null" class="draft-note" data-test="new-draft">
          <p class="draft-text">{{ t('listeners.draft.found') }}</p>
          <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" :disabled="!schema" @click="resumeNew">{{ t('listeners.draft.resume') }}</button>
          <button type="button" class="ui-btn ui-btn--small ui-btn--danger" @click="discardNew">{{ t('listeners.draft.discard') }}</button>
        </div>
        <ListenerList :items="items" :selected="editing?.key ?? null" :adoptable="adoptable" :tun-forms="tunForms" :shareable="shareable" :clients="hasClients" :users="hasUsers" :narrow="narrowList" :busy="busy || !schema" @action="onRowAction" />
      </DataCard>

      <section v-if="editing && schema" class="form-pane" :aria-labelledby="'listener-form-title'" data-test="listener-form">
        <div class="form-head">
          <h2 id="listener-form-title" ref="formHeading" class="form-title" tabindex="-1">{{ formTitle }}</h2>
          <div class="form-actions">
            <button type="button" class="ui-btn" data-test="form-close" @click="closeForm">{{ t('listeners.form.close') }}</button>
            <button type="button" class="ui-btn ui-btn--danger" data-test="form-discard" @click="discard">{{ t('listeners.form.discard') }}</button>
            <button ref="formSave" type="button" class="ui-btn ui-btn--tinted" :disabled="busy || !!conflict" data-test="form-save" @click="save">{{ t('listeners.form.save') }}</button>
          </div>
        </div>

        <EntryStaleBanner v-if="stale" :live="stale.live" :row-changed="stale.rowChanged" @reload="reloadAll" />
        <div v-if="refused.length" class="form-banner form-banner--danger" role="alert" data-test="form-refused">
          <p>{{ t('listeners.form.refused') }}</p>
          <ul class="form-refused">
            <li v-for="(m, i) in refused" :key="i">{{ m }}</li>
          </ul>
        </div>
        <p v-if="draftRestored" class="form-banner" data-test="form-draft">{{ t('listeners.form.draftRestored') }}</p>
        <div v-if="conflict" id="form-draft-conflict" class="form-banner form-banner--warn" role="alert" data-test="form-draft-conflict">
          <span>{{ t('listeners.form.draftConflict', conflictNames ?? { draft: '', current: '' }) }} {{ t('listeners.form.draftChoose') }}</span>
          <button type="button" class="ui-btn ui-btn--small ui-btn--tinted" data-test="use-draft" @click="useConflictDraft">{{ t('listeners.form.useDraft') }}</button>
          <button type="button" class="ui-btn ui-btn--small ui-btn--danger" data-test="drop-draft" @click="dropConflictDraft">{{ t('listeners.form.dropDraft') }}</button>
        </div>
        <p v-if="editing.certificate" class="form-banner" data-test="form-certificate">{{ t('listeners.form.certificate') }}</p>
        <p v-if="editedRow && (editedRow.user_ports || hasPaths(editedRow))" class="form-banner" data-test="form-shared">{{ editedRow.user_ports ? t('listeners.form.shared') : t('listeners.form.sharedPaths') }}</p>
        <!-- The short form says the Reality note under its own field. -->
        <p v-if="editing.noteKey && (fullForm || !quick?.includes('reality-site'))" class="form-banner" data-test="form-preset-note">{{ t(editing.noteKey) }}</p>
        <div v-if="editing.notes?.length" class="form-banner form-notes" data-test="form-import-notes">
          <p v-for="n in editing.notes" :key="n.key">{{ t(n.key, n.params ?? {}) }}</p>
        </div>

        <div
          data-test="form-body"
          :inert="conflict ? true : undefined"
          :aria-describedby="conflict ? 'form-draft-conflict' : undefined"
          :class="{ 'form-body--held': conflict }"
        >
        <EntryForm
          :key="formKey"
          ref="form"
          v-model="formValue"
          v-model:full="fullForm"
          :quick="quick"
          :schema="schema"
          side="server"
          :existing-names="existingNames"
          :used-ports="usedPorts"
          :rule-groups="ruleGroupEntries"
          :dns-groups="dnsGroupEntries"
          :default-dns="defaultDns"
          :client-groups="exitGroups"
          :certificate-sources="certSources"
          :pems="pems"
          :pem-holds="pemKinds"
          :dirs="session.dirs"
          :kind="editing.kind"
          :fresh="editing.fresh"
          :shared="editedRow?.users !== undefined"
        />
        </div>
        <!-- A long form's end: Save again, so it isn't a scroll back to the top away. -->
        <div class="form-foot">
          <button type="button" class="ui-btn ui-btn--tinted" :disabled="busy || !!conflict" data-test="form-save-end" @click="save">{{ t('listeners.form.save') }}</button>
        </div>
      </section>
    </div>

    <AddListenerDialog
      :open="addOpen"
      :generators="generators"
      :rule-groups="ruleGroups"
      :exit-groups="exitNames"
      :used-ports="allRanges"
      :existing-names="namesInUse(rows)"
      :used-networks="networksInUse(rows)"
      :tun-forms="tunForms"
      :tun-devices="tunDevices"
      :save-clients="hasClients ? entries.importClients : undefined"
      @create="openNew"
      @close="addOpen = false"
    />

    <ClientsDialog
      v-if="clientsUsed"
      :open="!!clientsOf"
      :item="clientsOf"
      :totals="frame?.shoesPeerTotals"
      :make-user="makeUser"
      @close="closeClients"
      @show="clientsOf && openShare(clientsOf, $event, focused())"
      @add="addClient"
      @remove="removeClient"
      @disable="disableListener"
    />

    <ListenerUsersDialog
      :open="!!usersItem"
      :item="usersItem"
      v-bind="userSharing.offers.value"
      :apply="applySharing"
      @close="userSharing.of.value = null"
    />

    <ShareDialog
      v-if="shareUsed"
      :open="!!sharing"
      :target="shareTarget"
      :client="shareClient"
      :name="sharing?.label ?? ''"
      :self-signed="mayBeSelfSigned(sharing?.row.entry ?? null, rows)"
      :own-note="hasUsers && !shareClient && sharing?.row.source === 'panel' && !!sharedBy(sharing.row.entry)"
      @close="closeShare"
    />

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
      :certificates="outOfDate"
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
        <p v-if="newConfigs" class="review-note" data-test="new-configs">{{ t('listeners.review.newConfigs', { count: newConfigs }, newConfigs) }}</p>
      </template>
    </ReviewDialog>
  </div>
</template>

<style scoped>
.review-note {
  margin: 0;
  color: var(--warning);
  font-size: 0.85rem;
  line-height: 1.5;
}

.listeners-view {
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

.listeners-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  align-items: start;
  min-width: 0;
}

.listeners-grid--split {
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
}

.list-card {
  min-width: 0;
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
