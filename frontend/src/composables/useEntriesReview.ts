// Review and apply for an entries page (useEntriesPage): a form's save, the row actions and
// Adopt, each shown in the review dialog and sent through the hub's pipeline. A 412 or 422 on
// a form's save leaves the form open with the operator's values, and a banner says why.
import { computed, shallowRef, type ComputedRef, type ShallowRef } from 'vue'
import type EntryForm from '../components/forms/EntryForm.vue'
import { addressText, controlNames, layers } from '../components/listeners/listener-info'
import { changedPaths, type ChangeSummary } from '../forms/change-summary'
import { ENTRY_DEFS, asWritten, withCurrentKeys, type EntryKind } from '../forms/entry-kinds'
import { sortKeys, type Schema } from '../lib/schema-walk'
import type { CheckResult, EntryRow, ManagedEntry } from '../types/hub'
import type { ApplyResponse, useHubConfig } from './useHubConfig'
import type { useHubEntries } from './useHubEntries'
import type { useReviewDialog } from './useReviewDialog'
import type { Editing } from './useEntriesPage'

type Obj = Record<string, unknown>

/** The focused control, if any (`<body>` is none). */
function focused(): HTMLElement | null {
  const a = document.activeElement
  return a instanceof HTMLElement && a !== document.body ? a : null
}

/** A row's actions; `resumeDraft` and `discardDraft` are its draft marker's, handled by useEntriesPage. */
export type EntryAction = 'edit' | 'toggle' | 'up' | 'down' | 'delete' | 'toYaml' | 'adopt' | 'resumeDraft' | 'discardDraft'

/** What a row action needs of a list item. */
export interface EntryItem {
  row: EntryRow
  /** A draft of the row in this browser: the row shows its marker (EntryRowDraft). */
  draft?: boolean
  /** The row's label everywhere: in titles and the messages the hub writes. */
  label: string
  /** Whether the entry has a name of its own (an unnamed one is renamed by position on Adopt). */
  named: boolean
  /** The controller's name for it, when that isn't `label` (an unnamed listener's `inbound-N`). */
  controlName?: string
}

type PendingKind = 'form' | 'row' | 'adopt'
export interface Pending {
  kind: PendingKind
  title: string
  base: string
  next: string
  run(message: string): Promise<ApplyResponse>
  /** After a 200 or 202. */
  done?(): void | Promise<void>
  /** A reload of the live file (`POST config/reload`): the review dialog's `reload` mode, with no diff. */
  reload?: boolean
  /** A form's save in words, for the review (spec 35): a new listener, or the settings that differ. */
  summary?: ChangeSummary
  /** A new entry of this kind: once it's applied, the page may offer what comes next. */
  added?: EntryKind
}


export type ChangeYaml = typeof import('../components/config/change-yaml')

/** What review and apply need of the page. */
export interface EntriesReviewContext {
  /** A review title: the page's `review.<key>` message for this row. */
  title(key: string, name: string, kind: EntryKind): string
  kindOfRow(r: EntryRow): EntryKind
  entries: ReturnType<typeof useHubEntries>
  config: ReturnType<typeof useHubConfig>
  review: ReturnType<typeof useReviewDialog>
  schema: ShallowRef<object | null>
  allRows: ComputedRef<EntryRow[]>
  managed: ComputedRef<ManagedEntry[]>
  custom: ComputedRef<string>
  /** The YAML a review compares; its writer loads with the first one (change-yaml.ts). */
  preview(rowsAfter: ManagedEntry[], customAfter?: string): Promise<string>
  changeYaml(): Promise<ChangeYaml>
  labelOf(key: string): string
  editing: ShallowRef<Editing | null>
  formValue: ShallowRef<Obj>
  form: Readonly<ShallowRef<InstanceType<typeof EntryForm> | null>>
  editedName: ComputedRef<string | null>
  stale: ShallowRef<{ live: number | null; rowChanged: boolean } | null>
  refused: ShallowRef<string[]>
  conflict: ShallowRef<unknown>
  reloadAll(): Promise<void>
  openRow(r: EntryRow): void
  closeForm(): void
  /** After a save: the form's draft goes with it. */
  saved(e: Editing): void
}

/** What the hub's check found, for the review. */
export type Found = Pick<CheckResult, 'impact' | 'certificates'>

/** What the hub's check said of a change shoes refuses. */
export interface Refused {
  refused: string[]
}

export function useEntriesReview(ctx: EntriesReviewContext) {
  const { title, kindOfRow, entries, config, review, schema, allRows, managed, custom, preview, changeYaml, labelOf, editing, formValue, form, editedName, stale, refused, conflict, reloadAll, openRow, closeForm } = ctx
  const pending = shallowRef<Pending | null>(null)
  const found = shallowRef<Found | null>(null)
  /** Why shoes would refuse the change the review shows: it can't be applied from there. */
  const refusal = shallowRef<string[]>([])
  const impact = computed(() => found.value?.impact ?? null)
  const certificates = computed(() => found.value?.certificates ?? [])
  const adoptInfo = shallowRef<{ first: boolean; comments: boolean; rename: { before: string; after: string } | null; renamedKey: { before: string; after: string } | null }>({
    first: false,
    comments: false,
    rename: null,
    renamedKey: null,
  })
  const starting = shallowRef(false)
  /**
   * The last apply's answer, for the page's EntryApplyStatus: set once the review settles, and
   * cleared when the operator starts another change (a review or a form) or dismisses it.
   */
  const status = shallowRef<ApplyResponse | null>(null)
  /** The kind of the entry the last apply added and shoes confirmed: the page offers its next step beside the status (spec 35). */
  const added = shallowRef<EntryKind | null>(null)
  /** A save that had nothing to save: the page says so where an apply's outcome would be. */
  const unchanged = shallowRef<string | null>(null)
  const clearStatus = () => {
    status.value = null
    added.value = null
    unchanged.value = null
  }
  /**
   * The control that opened the review, for focus to return to when it closes. A form's Save
   * disables itself while the hub checks the entry, which drops its focus, so `save` records it
   * before that.
   */
  let opener: HTMLElement | null = null

  function ask(p: Pending, checked: Found | Refused | null = null, from: HTMLElement | null = focused()) {
    opener = from
    clearStatus()
    pending.value = p
    const no = checked && 'refused' in checked ? checked.refused : null
    found.value = no ? null : (checked as Found | null)
    refusal.value = no ?? []
    review.show()
  }

  async function confirm(message: string) {
    const p = pending.value
    if (!p) return
    const res = await review.submit(() => p.run(message), 'reloading')
    // Every hub answer moves or confirms the live state; the composable reloaded the entries.
    await config.load()
    if (!res) return
    if (p.kind === 'form' && (res.status === 412 || res.status === 422)) {
      // The form stays open with the operator's values; the banner says why.
      review.close()
      if (res.status === 412) {
        // The composable reloaded the entries: did the revision that won touch this row too?
        const e = editing.value
        const now = e?.id != null ? allRows.value.find((r) => r.source === 'panel' && r.id === e.id) : undefined
        const rowChanged = !!e && e.id !== null && JSON.stringify(now?.entry ?? null) !== JSON.stringify(e.original)
        stale.value = { live: res.live ?? null, rowChanged }
      }
      else refused.value = res.problems?.length ? res.problems.map((x) => x.message) : [res.message ?? '']
      return
    }
    if (res.status === 200 || res.status === 202) {
      // A reload changes nothing on screen, so its dialog stays on the outcome.
      if (res.status === 200 && !p.reload) review.close()
      await p.done?.()
    }
    // After `done`, which may open a form (an adopted unnamed entry): the page keeps saying how
    // the apply went once the dialog is gone. A reload made no revision, so its dialog says it.
    if (res.result && !p.reload) {
      status.value = res
      added.value = p.added && res.status === 200 && res.result.outcome === 'applied' ? p.added : null
    }
  }

  async function loadLive() {
    review.close()
    await reloadAll()
  }

  /** Both sides of a review, read off the page's rows as they are now. */
  const sides = async (before: ManagedEntry[], after: ManagedEntry[], customAfter?: string) => {
    const [base, next] = await Promise.all([preview(before), preview(after, customAfter)])
    return { base, next }
  }

  const sorted = (entry: Obj, kind: EntryKind) =>
    schema.value ? (sortKeys(entry, { $ref: `#/$defs/${ENTRY_DEFS[kind]}` }, schema.value as Schema) as Obj) : entry

  async function save() {
    const e = editing.value
    // A conflicting draft waits for the operator's choice first.
    if (!e || !form.value || starting.value || conflict.value) return
    // Gate on every problem the form knows, not only the ones on screen.
    if (form.value.submit().length) return
    const entry = sorted(formValue.value, e.kind)
    const name = editedName.value ?? (e.id === null ? '' : labelOf(e.key))
    // Both in the schema's order, so a list whose items only order their keys otherwise is the same.
    const changed = e.original ? changedPaths(sorted(e.original, e.kind), entry) : []
    if (e.original && !changed.length) {
      // No review: there is nothing to look at, and applying it would only make an empty revision.
      ctx.saved(e)
      closeForm()
      clearStatus()
      unchanged.value = name
      return
    }
    const from = focused()
    starting.value = true
    refused.value = []
    let checked: Found | null = null
    try {
      const result = await entries.check(entry, e.id ?? undefined)
      if (!result.ok) {
        refused.value = result.problems.map((p) => p.message)
        return
      }
      checked = result
    } catch {
      // No impact to show; the hub checks again when it applies.
    } finally {
      starting.value = false
    }
    const before = managed.value
    const after =
      e.id === null
        ? [...before, { id: before.reduce((m, r) => Math.max(m, r.id), 0) + 1, enabled: true, note: '', entry }]
        : before.map((r) => (r.id === e.id ? { ...r, entry } : r))
    const finish = () => {
      ctx.saved(e)
      closeForm()
    }
    const yaml = await sides(before, after)
    ask(
      {
        kind: 'form',
        title: title(e.id === null ? 'add' : 'save', name, e.kind),
        ...yaml,
        summary:
          e.id !== null
            ? { changed }
            : e.kind === 'server'
              ? { added: { what: layers(entry), where: addressText(entry) } }
              : undefined,
        added: e.id === null ? e.kind : undefined,
        run: (message) => (e.id === null ? entries.add(entry, { message: message || undefined }) : entries.replace(e.id, entry, { message: message || undefined })),
        done: finish,
      },
      checked,
      from,
    )
  }

  /**
   * What applying a toggle or a delete does to the running shoes: the hub's check of the row
   * turned on (Enable) or off (Disable, and Delete, which renders the same file), or why shoes
   * refuses it. Null when the check doesn't answer; the hub checks again when it applies.
   */
  async function rowImpact(id: number, entry: Obj, enabled: boolean): Promise<Found | Refused | null> {
    starting.value = true
    try {
      const result = await entries.check(entry, id, enabled)
      return result.ok ? { impact: result.impact, certificates: result.certificates } : { refused: result.problems.map((p) => p.message) }
    } catch {
      return null
    } finally {
      starting.value = false
    }
  }

  async function rowAction(action: EntryAction, item: EntryItem) {
    const r = item.row
    if (action === 'edit') return openRow(r)
    if (action === 'adopt') return startAdopt(item)
    const id = r.id
    if (id === undefined || !r.entry) return
    const before = managed.value
    const name = item.label
    const kind = kindOfRow(r)
    const at = before.findIndex((m) => m.id === id)
    switch (action) {
      case 'toggle': {
        const enabled = r.enabled === false
        // A row stored under an old key name (`global_limits`) is written under the current one
        // (the hub refuses the old name), and a group's members as client_chains (asWritten).
        const entry = asWritten(r.entry)
        const after = before.map((m) => (m.id === id ? { ...m, enabled, entry } : m))
        // Recorded first: the row's buttons disable themselves while the hub checks.
        const from = focused()
        const [checked, yaml] = await Promise.all([rowImpact(id, entry, enabled), sides(before, after)])
        return ask(
          {
            kind: 'row',
            title: title(enabled ? 'enable' : 'disable', name, kind),
            ...yaml,
            run: (message) => entries.replace(id, entry, { enabled, message: message || undefined }),
          },
          checked,
          from,
        )
      }
      case 'up':
      case 'down': {
        const position = at + (action === 'up' ? -1 : 1)
        const after = [...before]
        const [moved] = after.splice(at, 1)
        after.splice(position, 0, moved)
        const from = focused()
        const yaml = await sides(before, after)
        return ask({ kind: 'row', title: title('move', name, kind), ...yaml, run: (message) => entries.move(id, position, message || undefined) }, null, from)
      }
      case 'delete': {
        const from = focused()
        const [checked, yaml] = await Promise.all([rowImpact(id, withCurrentKeys(r.entry), false), sides(before, before.filter((m) => m.id !== id))])
        return ask(
          {
            kind: 'row',
            title: title('delete', name, kind),
            ...yaml,
            run: (message) => entries.remove(id, message || undefined),
            done: () => {
              if (editing.value?.id === id) closeForm()
            },
          },
          checked,
          from,
        )
      }
      case 'toYaml': {
        const from = focused()
        const { appendItem } = await changeYaml()
        const yaml = await sides(
          before,
          before.filter((m) => m.id !== id),
          appendItem(custom.value, r.entry),
        )
        return ask(
          {
            kind: 'row',
            title: title('toYaml', name, kind),
            ...yaml,
            run: (message) => entries.toYaml(id, message || undefined),
            done: () => {
              if (editing.value?.id === id) closeForm()
            },
          },
          null,
          from,
        )
      }
    }
  }

  async function startAdopt(item: EntryItem) {
    const r = item.row
    if (r.source !== 'custom' || !r.entry) return
    const from = focused()
    // Preview against what the hub holds now, the list included, so both come from one state.
    const [{ customItems, cutItem, itemHasComments }] = await Promise.all([changeYaml(), reloadAll()])
    const cut = cutItem(custom.value, r.index)
    if (cut === null) return
    const nextId = managed.value.reduce((m, x) => Math.max(m, x.id), 0) + 1
    // The hub adopts an old `global_limits` as `global_settings` (entries.rs `rename_global_limits`).
    const entry = withCurrentKeys(r.entry)
    const after = [...managed.value, { id: nextId, enabled: true, note: '', entry }]
    const adoptedName = controlNames([...allRows.value.filter((x) => x !== r && !(x.source === 'custom' && x.index === r.index)), { ...r, source: 'panel', id: nextId, enabled: true }]).get(`panel:${nextId}`)
    adoptInfo.value = {
      first: r.index === 0 && customItems(custom.value).length > 0,
      comments: itemHasComments(custom.value, r.index),
      rename: item.named ? null : { before: item.controlName ?? item.label, after: adoptedName ?? `#${nextId}` },
      renamedKey: entry !== r.entry ? { before: 'global_limits', after: 'global_settings' } : null,
    }
    const unnamed = !item.named
    const yaml = await sides(managed.value, after, cut)
    ask({
      kind: 'adopt',
      title: title('adopt', item.label, kindOfRow(r)),
      ...yaml,
      run: (message) => entries.adopt(r.index, message || undefined),
      done: () => {
        // Its form opens next for an unnamed entry, so the operator can give it a stable name.
        const adopted = allRows.value.filter((x) => x.source === 'panel').at(-1)
        if (unnamed && adopted) openRow(adopted)
      },
    }, null, from)
  }

  /**
   * Reloads shoes on the live file, for files it reads that the hub doesn't write (rule-set
   * files, PEM paths): the review dialog's confirm step with no diff, then the outcome.
   */
  function askReload(reloadTitle: string) {
    ask({ kind: 'row', reload: true, title: reloadTitle, base: '', next: '', run: () => config.reload() })
  }

  const busy = computed(() => review.phase.value === 'reloading' || starting.value)

  /** The review's opener, once: the page returns focus to it when the dialog closes. */
  function takeOpener() {
    const o = opener
    opener = null
    return o
  }

  return { pending, refusal, impact, certificates, adoptInfo, starting, busy, status, added, unchanged, clearStatus, ask, sides, rowImpact, askReload, confirm, loadLive, save, rowAction, startAdopt, takeOpener }
}
