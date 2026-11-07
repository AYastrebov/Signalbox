// Shared checks for the entries pages' review dialog (specs/27-protocol-forms.md, Stage 5,
// "Focus comes back after the review dialog"). Not a spec file: the view specs call it.
import { expect } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'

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
