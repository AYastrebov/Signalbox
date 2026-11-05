import { afterEach, describe, expect, it } from 'vitest'
import { mount, enableAutoUnmount } from '@vue/test-utils'
import type { Problem } from '../../../types/hub'
import ProblemsPanel from '../ProblemsPanel.vue'

enableAutoUnmount(afterEach)

const p = (source: Problem['source'], line: number | null, message: string): Problem => ({ source, line, entry: null, message })

describe('ProblemsPanel', () => {
  it('lists problems in line order', () => {
    const w = mount(ProblemsPanel, {
      props: { problems: [p('shoes', 12, 'twelve'), p('yaml', 3, 'three'), p('rules', 7, 'seven')], pending: false },
    })
    const rows = w.findAll('[data-test="problem-line"]')
    expect(rows.map((r) => r.find('.problem-message').text())).toEqual(['three', 'seven', 'twelve'])
    expect(rows[0].find('.problem-where').text()).toBe('Line 3')
  })

  it('emits jump with the line when a problem is clicked', async () => {
    const w = mount(ProblemsPanel, { props: { problems: [p('shoes', 9, "duplicate name 'main'")], pending: false } })
    await w.find('[data-test="problem-line"]').trigger('click')
    expect(w.emitted('jump')).toEqual([[9]])
  })

  it('puts problems without a line under "Whole file", not as buttons', () => {
    const w = mount(ProblemsPanel, {
      props: { problems: [p('rules', null, 'two controllers'), p('yaml', 2, 'bad indent')], pending: false },
    })
    const whole = w.find('[data-test="problems-whole-file"]')
    expect(whole.find('.problems-group-title').text()).toBe('Whole file')
    expect(whole.text()).toContain('two controllers')
    expect(whole.find('button').exists()).toBe(false)
    expect(w.findAll('[data-test="problem-line"]')).toHaveLength(1)
  })

  it('labels each kind in text, not colour alone', () => {
    const w = mount(ProblemsPanel, {
      props: { problems: [p('yaml', 1, 'a'), p('rules', 2, 'b'), p('shoes', 3, 'c')], pending: false },
    })
    expect(w.findAll('.problem-source').map((s) => s.text())).toEqual(['YAML', 'Panel rule', 'shoes check'])
  })

  it('says when there is nothing to fix, and when a check is running', async () => {
    const w = mount(ProblemsPanel, { props: { problems: [], pending: false } })
    expect(w.text()).toContain('No problems found.')
    await w.setProps({ pending: true })
    expect(w.text()).toContain('Checking…')
  })
})
