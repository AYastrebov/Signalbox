import { flushPromises, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { vi } from 'vitest'

/**
 * Opens the review's "Show changes" (spec 35: on the entries pages the diff waits behind it),
 * and waits for the diff to load. jsdom doesn't toggle a <details> on a click of its summary.
 */
export async function showChanges(w: Pick<VueWrapper | DOMWrapper<Element>, 'find'>): Promise<void> {
  const fold = w.find('details[data-test="changes"]')
  if (fold.exists() && !(fold.element as HTMLDetailsElement).open) {
    ;(fold.element as HTMLDetailsElement).open = true
    await fold.trigger('toggle')
  }
  await vi.dynamicImportSettled()
  await flushPromises()
}
