// The machinery an entries page shares (specs/27-protocol-forms.md, "Pages"): the Listeners
// page and the Exits page list the hub's entries of their kinds, open panel rows in a form,
// keep unsaved forms as drafts, and send every change through the review dialog and the hub's
// pipeline (useEntriesReview). A page keeps what is its own (the list's columns, presets, the Add dialog) and
// names its template refs `form`, `formHeading`, `formSave` (the form's top Save) and `listCard`,
// which this reads.
//
// Drafts live in the page's namespace (`<page>:new`, `<page>:<id>`), so one page never shows,
// overwrites or drops another's. A row with a draft carries a marker in the list (`hasDraft`,
// EntryRowDraft) whose Resume and Discard are the row actions `resumeDraft` and `discardDraft`.
import { computed, inject, nextTick, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { routeLocationKey, routerKey } from 'vue-router'
import type EntryForm from '../components/forms/EntryForm.vue'
import { rowKey } from '../components/listeners/listener-info'
import { asWritten } from '../forms/entry-kinds'
import type { EntryKind } from '../forms/validate'
import type { QuickField } from '../forms/registry/types'
import type { Message } from '../forms/wireguard-conf'
import { useSessionStore } from '../stores/session'
import type { EntryRow, ManagedEntry } from '../types/hub'
import { useEntriesReview, type EntryAction, type EntryItem } from './useEntriesReview'
import { entryDraftKeys, useEntryDraft } from './useEntryDraft'
import { useHubConfig } from './useHubConfig'
import { useHubEntries } from './useHubEntries'
import { useHubReturn } from './useHubReturn'
import { useReviewDialog } from './useReviewDialog'

export type { EntryAction, EntryItem, Found, Pending } from './useEntriesReview'

type Obj = Record<string, unknown>

export interface Editing {
  key: string
  id: number | null
  fresh: boolean
  /** The entry the form opened from (null for a new one): a draft is saved only once it differs. */
  original: Obj | null
  /** What a row's draft records as its base: the row as it was when the form opened. */
  base: { live: number | null; entry: Obj } | null
  certificate: boolean
  noteKey?: string
  /** What an import has to say, by i18n key. */
  notes?: Message[]
  /** A listener from a preset: its short form's fields (spec 35). A resumed draft has none, and opens in the full form. */
  quick?: readonly QuickField[]
  /** Which form, and which schema the entry's keys are sorted by. */
  kind: EntryKind
}

/** A row draft: the operator's entry, and the row it was made from. A new entry's has no base. */
export interface StoredDraft {
  base: { live: number | null; entry: Obj } | null
  entry: Obj
}

/** Where a new entry came from: a preset flags a missing certificate, and may carry a note. */
export interface NewFrom {
  certificate: boolean
  noteKey?: string
  notes?: Message[]
  quick?: readonly QuickField[]
  kind?: EntryKind
}

export interface EntriesPageOptions {
  page: 'listeners' | 'exits' | 'routing' | 'certificates' | 'global'
  /** The entry kinds this page lists and edits; the first is the default form. */
  kinds: EntryKind[]
  /** The kind's noun, passed to the page's review titles as `{noun}`. */
  noun: (kind: EntryKind) => string
  /** A row's label (default: its name, else `#<id>`, else its position). */
  label?: (r: EntryRow) => string
  /** Off where there's no config to read: direct mode, or a hub that doesn't offer the page's forms. */
  enabled?: boolean
}

/**
 * The key an entry of `kind` is named by: the kind's own key for a group, a certificate source
 * and a PEM (`pem`, the schema's required name key), `name` for the rest. The singletons,
 * `global_settings` and `cache_file`, have no name: the hub names them by kind (entries.rs `noun`),
 * and their `name` lookup finds nothing.
 */
const NAME_KEYS: Partial<Record<EntryKind, string>> = {
  client_group: 'client_group',
  rule_source_group: 'rule_source_group',
  rule_group: 'rule_group',
  dns_group: 'dns_group',
  certificate_source: 'certificate_source',
  pem: 'pem',
}

/** An entry's own name, by its kind's name key. */
const nameOf = (entry: Obj, kind: EntryKind) => {
  const v = entry[NAME_KEYS[kind] ?? 'name']
  return typeof v === 'string' && v ? v : null
}

const defaultLabel = (r: EntryRow) => (r.source === 'panel' ? `#${r.id}` : r.name ?? `#${r.index + 1}`)

export function useEntriesPage(opts: EntriesPageOptions) {
  const { t } = useI18n()
  const entries = useHubEntries()
  const config = useHubConfig()
  const session = useSessionStore()
  const label = opts.label ?? defaultLabel
  const title = (key: string, name: string, kind: EntryKind) => t(`${opts.page}.review.${key}`, { name, noun: opts.noun(kind) })
  const kindOfRow = (r: EntryRow): EntryKind => (opts.kinds.includes(r.kind as EntryKind) ? (r.kind as EntryKind) : opts.kinds[0])

  const schema = shallowRef<object | null>(null)
  const schemaError = shallowRef<string | null>(null)

  async function reloadAll() {
    await Promise.all([entries.load(), config.load()])
  }

  onMounted(async () => {
    if (opts.enabled === false) return
    await Promise.all([
      reloadAll(),
      loadSchema(),
    ])
  })

  /** The schema alone, when it was what didn't load. */
  const loadSchema = () =>
    config.schema().then(
      (s) => {
        schema.value = s
        schemaError.value = null
      },
      (e: unknown) => (schemaError.value = e instanceof Error ? e.message : String(e)),
    )
  // An open form keeps the revision it was made on, so its save still says when someone got there first.
  useHubReturn(computed(() => opts.enabled !== false && !editing.value && (entries.error.value || schemaError.value)), () =>
    Promise.all([reloadAll(), schema.value ? null : loadSchema()]),
  )

  // ── The list ──
  /** Every row from every source, of every kind: names, ports and positions are shared. */
  const allRows = computed<EntryRow[]>(() => entries.view.value?.rows ?? [])
  /** This page's rows. */
  const rows = computed(() => allRows.value.filter((r) => opts.kinds.includes(r.kind as EntryKind)))
  const live = computed(() => entries.view.value?.live ?? null)
  const labelOf = (key: string) => {
    const r = allRows.value.find((x) => rowKey(x) === key)
    return r ? label(r) : ''
  }

  /** The live revision's managed rows, the base of every preview. */
  const managed = computed<ManagedEntry[]>(() => config.view.value?.managed ?? [])
  const custom = computed(() => config.view.value?.custom_yaml ?? '')
  const changeYaml = () => import('../components/config/change-yaml')
  const preview = async (rowsAfter: ManagedEntry[], customAfter = custom.value) => (await changeYaml()).renderManaged(rowsAfter) + customAfter

  // ── The form ──
  const editing = shallowRef<Editing | null>(null)
  const formValue = shallowRef<Obj>({})
  const formKey = shallowRef(0)
  // The page's template refs, by these names: `ref="form"`, `ref="formHeading"`, `ref="listCard"`.
  const form = useTemplateRef<InstanceType<typeof EntryForm>>('form')
  const formHeading = useTemplateRef<HTMLElement>('formHeading')
  const listCard = useTemplateRef<{ $el: HTMLElement }>('listCard')
  const formSave = useTemplateRef<HTMLButtonElement>('formSave')
  /** A 412: the revision that won, and whether it changed this row too. The form keeps the operator's values. */
  const stale = shallowRef<{ live: number | null; rowChanged: boolean } | null>(null)
  const refused = shallowRef<string[]>([])
  const draftRestored = shallowRef(false)
  /** A row draft made from an older version of the row: offered, not applied. */
  const conflict = shallowRef<StoredDraft | null>(null)
  /** The control that opened the form, to return focus to when it closes. */
  let opener: HTMLElement | null = null

  const owner = computed(() => session.username ?? '')
  const draftFor = (key: string) => useEntryDraft(`${opts.page}:${key}`, owner.value)
  const draftKeyOf = (e: Editing) => (e.id === null ? 'new' : String(e.id))

  function readDraft(key: string): StoredDraft | null {
    const raw = draftFor(key).load()
    return raw && raw.entry && typeof raw.entry === 'object' && !Array.isArray(raw.entry) ? (raw as unknown as StoredDraft) : null
  }
  const newDraft = shallowRef<Obj | null>(null)
  /** The ids of this page's rows with a draft in this browser. */
  const rowDrafts = shallowRef<ReadonlySet<string>>(new Set())
  const refreshRowDrafts = () => (rowDrafts.value = new Set(entryDraftKeys(owner.value, opts.page).filter((k) => k !== 'new')))
  function markRowDraft(id: number, on: boolean) {
    const key = String(id)
    if (rowDrafts.value.has(key) === on) return
    const next = new Set(rowDrafts.value)
    if (on) next.add(key)
    else next.delete(key)
    rowDrafts.value = next
  }
  /** Whether a panel row has a draft to show in the list: not while its form is open, which says so itself. */
  const hasDraft = (r: EntryRow) => r.source === 'panel' && r.id !== undefined && rowDrafts.value.has(String(r.id)) && editing.value?.id !== r.id
  watch(
    owner,
    () => {
      newDraft.value = readDraft('new')?.entry ?? null
      refreshRowDrafts()
    },
    { immediate: true },
  )

  // Drafts of rows that are gone hold secrets for nothing: drop this page's whenever the list loads.
  watch(
    () => entries.view.value,
    (v) => {
      if (!v) return
      const ids = new Set(v.rows.filter((r) => r.source === 'panel').map((r) => String(r.id)))
      for (const key of entryDraftKeys(owner.value, opts.page)) {
        if (key !== 'new' && !ids.has(key)) draftFor(key).clear()
        // Reading drops a draft past its 24 hours.
        else draftFor(key).load()
      }
      refreshRowDrafts()
    },
  )

  const editedName = computed(() => (editing.value ? nameOf(formValue.value, editing.value.kind) : null))

  watch(formValue, (v) => {
    const e = editing.value
    // While a conflicting draft waits for the operator's choice, the stored one stays as it is.
    if (!e || conflict.value) return
    const d = draftFor(draftKeyOf(e))
    // Opened under its current keys, an old row's form is still unchanged until the operator edits it.
    const same = !!e.original && JSON.stringify(v) === JSON.stringify(asWritten(e.original))
    if (same) d.clear()
    else d.save({ base: e.base, entry: v } satisfies StoredDraft)
    if (e.id === null) newDraft.value = v
    else markRowDraft(e.id, !same)
  })

  async function openForm(next: Editing, value: Obj, from?: HTMLElement | null) {
    const active = document.activeElement
    if (!editing.value) opener = from ?? (active instanceof HTMLElement && active !== document.body ? active : null)
    editing.value = next
    formValue.value = value
    formKey.value++
    // A new edit: the last apply's status has said its piece.
    actions.clearStatus()
    stale.value = null
    refused.value = []
    await nextTick()
    // Below 1024 px the list hides, and with it the button that had focus.
    formHeading.value?.scrollIntoView?.({ block: 'start' })
    formHeading.value?.focus()
    // A preset without a certificate opens with the identity flagged and focused.
    if (next.certificate) form.value?.submit()
  }

  /** Opens the form on a new entry; focus returns to `focusBack` (the Add button) when it closes. */
  function openNew(entry: Obj, from: NewFrom, focusBack?: HTMLElement | null) {
    draftRestored.value = false
    conflict.value = null
    void openForm(
      { key: 'new', id: null, fresh: true, original: null, base: null, certificate: from.certificate, noteKey: from.noteKey, notes: from.notes, quick: from.quick, kind: from.kind ?? opts.kinds[0] },
      entry,
      focusBack,
    )
  }

  /** A new entry's draft holds only the entry: its kind is read off its keys, as the hub does (managed.rs entry_kind). */
  function draftKind(entry: Obj): EntryKind {
    if (opts.kinds.includes('global_settings') && ('global_settings' in entry || 'global_limits' in entry)) return 'global_settings'
    for (const kind of ['client_group', 'rule_source_group', 'rule_group', 'dns_group', 'certificate_source', 'pem'] as const) if (opts.kinds.includes(kind) && kind in entry) return kind
    if (opts.kinds.includes('cache_file') && 'cache_file_path' in entry) return 'cache_file'
    if (opts.kinds.includes('tun') && ('device_name' in entry || 'device_fd' in entry) && !('protocol' in entry)) return 'tun'
    return opts.kinds.includes('server') ? 'server' : opts.kinds[0]
  }

  function resumeNew() {
    if (!newDraft.value) return
    draftRestored.value = true
    conflict.value = null
    void openForm({ key: 'new', id: null, fresh: true, original: null, base: null, certificate: false, kind: draftKind(newDraft.value) }, newDraft.value)
  }

  function discardNew() {
    draftFor('new').clear()
    newDraft.value = null
  }

  function openRow(r: EntryRow) {
    if (r.source !== 'panel' || r.id === undefined || !r.entry) return
    const saved = readDraft(String(r.id))
    const current = JSON.stringify(r.entry)
    const same = saved !== null && JSON.stringify(saved.base?.entry ?? null) === current
    draftRestored.value = same
    // Someone changed the row since the draft was made: offer it, don't apply it.
    conflict.value = saved && !same ? saved : null
    // An entry with a key under its old name, or a group with its members in an old spelling,
    // opens as the panel writes it (asWritten), so a save writes that; `original` and `base` stay the row as the hub holds it.
    void openForm(
      { key: rowKey(r), id: r.id, fresh: false, original: r.entry, base: { live: live.value, entry: r.entry }, certificate: false, kind: kindOfRow(r) },
      same ? asWritten(saved.entry) : asWritten(r.entry),
    )
  }

  // ── Links that arrive (specs/37-exits-and-routing.md) ──
  // `?edit=<row id>` opens that row's form as its Edit does, and the address goes back to the plain
  // one, so a reload or Back doesn't open it again. An id that's gone leaves the list.
  // Injected, not `useRoute`: a spec mounts a page without a router.
  const route = inject(routeLocationKey, null)
  const router = inject(routerKey, null)
  watch(
    () => [route?.query.edit, entries.view.value, schema.value, schemaError.value] as const,
    ([edit, view]) => {
      if (edit === undefined || !route || !view || !(schema.value || schemaError.value)) return
      const query = { ...route.query }
      delete query.edit
      void router?.replace({ query, hash: route.hash })
      const row = rows.value.find((r) => r.source === 'panel' && String(r.id) === edit && r.kind !== 'cache_file')
      // Already open: its values stay as they are.
      if (row && schema.value && editing.value?.id !== row.id) openRow(row)
    },
    // After the mount: the form's heading takes focus.
    { flush: 'post' },
  )

  function useConflictDraft() {
    const d = conflict.value
    const e = editing.value
    if (!d || !e) return
    conflict.value = null
    draftRestored.value = true
    // Its base is now the row as it is: the operator chose their values over the change.
    formValue.value = d.entry
    formKey.value++
  }

  function dropConflictDraft() {
    const e = editing.value
    conflict.value = null
    if (e) draftFor(draftKeyOf(e)).clear()
    if (e?.id != null) markRowDraft(e.id, false)
  }

  /** A row marker's Discard: the draft goes (the marker sends focus to the row's Edit). */
  function discardRowDraft(r: EntryRow) {
    if (r.id === undefined) return
    draftFor(String(r.id)).clear()
    markRowDraft(r.id, false)
  }

  /** Set while a modal is still open over the page: focus goes back once it closes. */
  let focusAfterDialog = false

  async function returnFocus() {
    if (review.open.value) {
      // An unconfirmed save keeps the dialog open on its outcome; the opener sits behind it.
      focusAfterDialog = true
      return
    }
    await nextTick()
    const back = opener
    opener = null
    if (back?.isConnected && !(back as HTMLButtonElement).disabled) {
      back.focus()
      return
    }
    focusHeading()
  }

  /** The list's heading, else the page's. */
  function focusHeading() {
    const heading = listCard.value?.$el.querySelector<HTMLElement>('.card-title') ?? document.querySelector<HTMLElement>('.page-title')
    if (heading) {
      heading.tabIndex = -1
      heading.focus()
    }
  }

  const usable = (el: HTMLElement | null | undefined): el is HTMLElement => !!el?.isConnected && !(el as HTMLButtonElement).disabled

  /**
   * After a review closes over a page whose form stayed as it was (Escape, Cancel, a 412 or
   * 422, a row action's outcome): back to the control that opened it, else the open form's
   * Save, else the heading. It runs after the dialog's own close, which would focus `<body>`.
   */
  async function focusAfterReview(back: HTMLElement | null) {
    await nextTick()
    if (usable(back)) back.focus()
    else if (editing.value && usable(formSave.value)) formSave.value.focus()
    else focusHeading()
  }

  /** How many times the form has closed: a review the form closed under leaves focus to closeForm. */
  let formCloses = 0
  let formClosesAtReview = 0

  function closeForm() {
    formCloses++
    editing.value = null
    stale.value = null
    refused.value = []
    conflict.value = null
    void returnFocus()
  }

  function discard() {
    const e = editing.value
    if (e) draftFor(draftKeyOf(e)).clear()
    if (e?.id === null) newDraft.value = null
    else if (e?.id != null) markRowDraft(e.id, false)
    closeForm()
  }

  /** Who a conflicting draft was written for, and who the row is now. */
  const conflictNames = computed(() => {
    const d = conflict.value
    const e = editing.value
    if (!d || !e) return null
    const was = d.base?.entry ? nameOf(d.base.entry, e.kind) : null
    return { draft: was ?? `#${e.id}`, current: labelOf(e.key) }
  })

  // ── Review and apply ──
  const review = useReviewDialog()
  watch(
    () => review.open.value,
    (open) => {
      if (open) {
        formClosesAtReview = formCloses
        return
      }
      const back = actions.takeOpener()
      if (focusAfterDialog) {
        focusAfterDialog = false
        void returnFocus()
      } else if (formCloses === formClosesAtReview) void focusAfterReview(back)
      // Otherwise the form closed under the review (an applied save, its row deleted), and
      // closeForm has sent focus to the form's opener.
    },
  )

  const actions = useEntriesReview({
    title,
    kindOfRow,
    entries,
    config,
    review,
    schema,
    allRows,
    managed,
    custom,
    preview,
    changeYaml,
    labelOf,
    editing,
    formValue,
    form,
    editedName,
    stale,
    refused,
    conflict,
    reloadAll,
    openRow,
    closeForm,
    saved: (e) => {
      draftFor(draftKeyOf(e)).clear()
      if (e.id === null) newDraft.value = null
      else markRowDraft(e.id, false)
    },
  })

  /** The shared row actions, and a row marker's Resume (the row's form, on its draft) and Discard. */
  function rowAction(action: EntryAction, item: EntryItem) {
    if (action === 'resumeDraft') return openRow(item.row)
    if (action === 'discardDraft') return discardRowDraft(item.row)
    return actions.rowAction(action, item)
  }

  /** The apply status's Dismiss: its button goes, so focus goes to the list's or page's heading. */
  async function dismissStatus() {
    actions.clearStatus()
    await nextTick()
    focusHeading()
  }

  return {
    entries,
    config,
    schema,
    schemaError,
    reloadAll,
    // The list
    allRows,
    rows,
    live,
    labelOf,
    managed,
    custom,
    // The form
    editing,
    formValue,
    formKey,
    stale,
    refused,
    draftRestored,
    editedName,
    openForm,
    openRow,
    openNew,
    closeForm,
    discard,
    returnFocus,
    // Drafts and their conflicts
    newDraft,
    resumeNew,
    discardNew,
    conflict,
    conflictNames,
    useConflictDraft,
    dropConflictDraft,
    hasDraft,
    // Review and apply, row actions and Adopt: pending, impact, adoptInfo, starting, busy, ask,
    // confirm, loadLive, save, rowAction, startAdopt; the last apply's `status` (EntryApplyStatus)
    // and `dismissStatus`.
    review,
    dismissStatus,
    ...actions,
    rowAction,
  }
}
