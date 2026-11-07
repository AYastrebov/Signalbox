import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import DiffView from '../DiffView.vue'

enableAutoUnmount(afterEach)

// Thirty lines with one change near the end: what the review shows with six or more entries.
const lines = (changed: string) => Array.from({ length: 30 }, (_, i) => (i === 24 ? changed : `line${i}: ${i}`)).join('\n') + '\n'

async function mountDiff(base: string, next: string) {
  const w = mount(DiffView, {
    props: { base, next, label: 'Changes', unchangedLabel: '$ unchanged lines', showAll: 'Show all lines', foldAll: 'Fold unchanged lines' },
    attachTo: document.body,
  })
  await flushPromises()
  return w
}

describe('DiffView', () => {
  it('opens on the change: unchanged context folds to three lines around it', async () => {
    const w = await mountDiff(lines('line24: old'), lines('line24: new'))
    const folded = w.findAll('.cm-collapsedLines')
    expect(folded.map((f) => f.text())).toEqual(['21 unchanged lines'])
    expect(w.find('.cm-changedLine').text()).toBe('line24: new')
    // The first line in the box is the fold, then the context, then the change.
    expect(w.text()).not.toContain('line0: 0')
    expect(w.text()).toContain('line21: 21')
  })

  it('shows every line on demand, from a button that stays put', async () => {
    const w = await mountDiff(lines('line24: old'), lines('line24: new'))
    const button = w.find('[data-test="diff-fold"]')
    expect(button.text()).toBe('Show all lines')
    expect(button.attributes('aria-pressed')).toBe('false')
    await button.trigger('click')
    await flushPromises()
    expect(w.findAll('.cm-collapsedLines')).toHaveLength(0)
    expect(w.find('[data-test="diff-fold"]').text()).toBe('Fold unchanged lines')
    expect(w.find('[data-test="diff-fold"]').attributes('aria-pressed')).toBe('true')
  })

  it('offers no button when nothing folds', async () => {
    const w = await mountDiff('a: 1\n', 'a: 2\n')
    expect(w.find('[data-test="diff-fold"]').exists()).toBe(false)
  })

  it('marks a changed masked secret changed and leaves an unchanged one alone', async () => {
    const w = await mountDiff('password: [hidden 1]\nkey: [hidden 2]\n', 'password: [hidden 3]\nkey: [hidden 2]\n')
    const changed = w.findAll('.cm-changedLine').map((l) => l.text())
    expect(changed).toEqual(['password: [hidden 3]'])
  })

  it('is one labelled tab stop', async () => {
    const w = await mountDiff('a: 1\n', 'a: 2\n')
    const content = w.find('.cm-content')
    expect(content.attributes('tabindex')).toBe('0')
    expect(content.attributes('aria-label')).toBe('Changes')
  })
})
