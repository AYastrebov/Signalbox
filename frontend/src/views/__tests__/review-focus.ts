// Shared checks for the entries pages' review dialog (specs/27-protocol-forms.md, Stage 5,
// "Focus comes back after the review dialog"). Not a spec file: the view specs call it.
import { expect } from 'vitest'
import { flushPromises, type DOMWrapper, type VueWrapper } from '@vue/test-utils'

async function settle() {
  for (let i = 0; i < 6; i++) await flushPromises()
}

const openReview = (w: VueWrapper) => w.find('dialog.review-dialog[open]')
const save = (w: VueWrapper) => w.get('[data-test="form-save"]')

async function clickSave(w: VueWrapper, focused: boolean) {
  const el = save(w).element as HTMLElement
  // A browser blurs a button that disables itself while focused, and Safari never focuses a
  // clicked one: either way the dialog opens with nothing focused behind it.
  if (focused) el.focus()
  else (document.activeElement as HTMLElement | null)?.blur()
  await save(w).trigger('click')
  await settle()
  expect(openReview(w).exists()).toBe(true)
}

/**
 * With a form open and changed: the review a Save opens returns focus to Save when it closes
 * with Escape or Cancel, and to `opener()` (what opened the form) after Apply closes the form.
 */
export async function expectSaveFocusReturn(w: VueWrapper, opener: () => Element) {
  await clickSave(w, true)
  await openReview(w).trigger('cancel')
  await settle()
  expect(openReview(w).exists()).toBe(false)
  expect(document.activeElement).toBe(save(w).element)

  await clickSave(w, false)
  await openReview(w).get('[data-test="cancel"]').trigger('click')
  await settle()
  expect(openReview(w).exists()).toBe(false)
  expect(document.activeElement).toBe(save(w).element)

  await clickSave(w, true)
  await openReview(w).get('[data-test="confirm"]').trigger('click')
  await settle()
  expect(w.find('[data-test="form-save"]').exists()).toBe(false)
  expect(document.activeElement).toBe(opener())
}

/** Saves the open form through the review and expects the 412 banner, naming the row when `rowChanged`. */
export async function expectStaleSave(w: VueWrapper, rowChanged: boolean) {
  await clickSave(w, true)
  await openReview(w).get('[data-test="confirm"]').trigger('click')
  await settle()
  const banner = w.get('[data-test="form-stale"]')
  expect(banner.text()).toContain('Someone applied revision')
  if (rowChanged) expect(banner.text()).toContain('This entry was changed in that revision too')
  else expect(banner.text()).not.toContain('changed in that revision too')
  // The banner speaks of an entry on every page, never a listener.
  expect(banner.text()).not.toContain('listener')
}

/**
 * An edited row's draft shows in the list after a reload (Stage 5, "An edited row's draft shows
 * in the list"): `seed` stores a draft of the panel row `id` on `page` as the form would, then
 * `mount` loads the page. The row carries a marker with Resume and Discard; Resume opens the
 * form on the draft, Discard drops it and sends focus to the row's Edit.
 */
export async function expectRowDraft(opts: {
  page: string
  id: number
  mount: () => Promise<VueWrapper>
  row: (w: VueWrapper) => { find(s: string): { exists(): boolean } } & { get(s: string): { trigger(e: string): Promise<void>; element: Element } }
}) {
  const { useEntryDraft } = await import('../../composables/useEntryDraft')
  const { mockHubFetch } = await import('../../mock/hub')
  const view = (await (await mockHubFetch('/entries')).json()) as { live: number | null; rows: Array<{ source: string; id?: number; entry: Record<string, unknown> | null }> }
  const entry = view.rows.find((r) => r.source === 'panel' && r.id === opts.id)!.entry!
  useEntryDraft(`${opts.page}:${opts.id}`, 'admin').save({ base: { live: view.live, entry }, entry: { ...entry, note_from_draft: true } })

  let w = await opts.mount()
  expect(opts.row(w).find('[data-test="row-draft"]').exists()).toBe(true)
  // Resume opens the form on the draft, as opening the row does; the marker hides while it's open.
  await opts.row(w).get('[data-test="row-draft-resume"]').trigger('click')
  await settle()
  expect(w.find('[data-test="form-draft"]').exists()).toBe(true)
  expect(opts.row(w).find('[data-test="row-draft"]').exists()).toBe(false)
  await w.get('[data-test="form-close"]').trigger('click')
  await settle()
  expect(opts.row(w).find('[data-test="row-draft"]').exists()).toBe(true)

  // Discard drops it, here and after another reload.
  w.unmount()
  w = await opts.mount()
  await opts.row(w).get('[data-test="row-draft-discard"]').trigger('click')
  await settle()
  expect(opts.row(w).find('[data-test="row-draft"]').exists()).toBe(false)
  expect(useEntryDraft(`${opts.page}:${opts.id}`, 'admin').load()).toBeNull()
  expect(document.activeElement).toBe(opts.row(w).get('[data-test="action-edit"]').element)
  w.unmount()
  w = await opts.mount()
  expect(opts.row(w).find('[data-test="row-draft"]').exists()).toBe(false)
  return w
}

type Row = Pick<DOMWrapper<Element>, 'get' | 'find' | 'findAll'>

/**
 * Chooses an action from a row's More menu as a click does (`action` is the item's `data-test`
 * after `action-`: `toggle`, `up`, `down`, `reload`, `to-yaml`, `delete`). The menu puts focus
 * on its button before the page hears of it, so the page records that button as the opener.
 */
export async function chooseRowAction(row: Row, action: string) {
  await row.get('[data-test="row-menu"]').trigger('click')
  await row.get(`[data-test="action-${action}"]`).trigger('click')
}

/** A row's More menu items, by their `data-test` after `action-` (unavailable ones in brackets); the menu is closed again. */
export async function rowMenu(row: Row): Promise<string[]> {
  const button = row.get('[data-test="row-menu"]')
  await button.trigger('click')
  const items = row.findAll('[role="menuitem"]').map((i) => {
    const id = (i.attributes('data-test') ?? '').replace(/^action-/, '')
    return i.attributes('aria-disabled') === 'true' ? `(${id})` : id
  })
  await row.get('[role="menu"]').trigger('keydown', { key: 'Escape' })
  return items
}
