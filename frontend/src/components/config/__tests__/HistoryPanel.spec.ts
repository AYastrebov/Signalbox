import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { hubConfigKey } from '../../../composables/config-context'
import type { ApplyResponse } from '../../../composables/useHubConfig'
import type { CheckResult, Outcome, Revision, RevisionSummary } from '../../../types/hub'

vi.mock('../DiffView.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ props: { base: String, next: String, label: String }, setup: (p) => () => h('pre', { class: 'diff-stub' }, `${p.base}=>${p.next}`) }) }
})

import { useSessionStore } from '../../../stores/session'
import HistoryPanel from '../HistoryPanel.vue'

enableAutoUnmount(afterEach)

const summary = (id: number, outcome: Outcome = 'applied', extra: Partial<RevisionSummary> = {}): RevisionSummary => ({
  id,
  created_at: Math.floor(Date.now() / 1000) - 60 * id,
  actor: 'admin',
  message: '',
  outcome,
  shoes_message: null,
  restored_from: null,
  ...extra,
})
const page = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => summary(from - i))

const api = vi.hoisted(() => ({ revisions: vi.fn(), revision: vi.fn(), restore: vi.fn(), check: vi.fn() }))

async function mountPanel(props: Record<string, unknown> = {}) {
  const w = mount(HistoryPanel, {
    props: { liveId: 30, blocked: false, ...props },
    global: { stubs: { RouterLink: true }, provide: { [hubConfigKey as symbol]: api } },
  })
  await flushPromises()
  return w
}

beforeEach(() => {
  setActivePinia(createPinia())
  api.revisions.mockReset().mockResolvedValue(page(30, 6))
  api.revision.mockReset().mockImplementation(async (id: number): Promise<Revision> => ({
    ...summary(id),
    custom_yaml: `rev: ${id}\n`,
    rendered_yaml: `rev: ${id}\n`,
    managed: [],
  }))
  api.check.mockReset().mockResolvedValue({ ok: true, problems: [], impact: { kind: 'reload', dropped: [] }, certificates: [] } satisfies CheckResult)
  api.restore.mockReset().mockResolvedValue({ status: 200, result: { outcome: 'applied', revision: summary(31), problems: [], shoes_message: null } } satisfies ApplyResponse)
})

describe('HistoryPanel', () => {
  it('says users are not in it, where there are users', async () => {
    expect((await mountPanel()).find('[data-test="history-users"]').exists()).toBe(false)
    useSessionStore().features = ['users']
    expect((await mountPanel()).get('[data-test="history-users"]').text()).toContain("doesn't bring back or remove anyone")
  })

  it('throws a clear error when no ancestor provides the hub config', () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(() => mount(HistoryPanel, { props: { liveId: 30, blocked: false } })).toThrow(/useHubConfig was not provided/)
    quiet.mockRestore()
  })


  it('loads 25 and pages older ones with before', async () => {
    const w = await mountPanel()
    expect(api.revisions).toHaveBeenCalledWith()
    expect(w.findAll('[data-test="history-row"]')).toHaveLength(25)

    api.revisions.mockResolvedValue(page(5, 1))
    await w.find('[data-test="history-older"]').trigger('click')
    await flushPromises()
    expect(api.revisions).toHaveBeenLastCalledWith(6)
    expect(w.findAll('[data-test="history-row"]')).toHaveLength(30)
    // A short page is the end.
    expect(w.find('[data-test="history-older"]').exists()).toBe(false)
  })

  it('shows no Load older for a short first page, and the empty note for none', async () => {
    api.revisions.mockResolvedValue(page(3, 1))
    expect((await mountPanel()).find('[data-test="history-older"]').exists()).toBe(false)
    api.revisions.mockResolvedValue([])
    expect((await mountPanel()).find('[data-test="history-empty"]').exists()).toBe(true)
  })

  it('labels every outcome in text and with a shape', async () => {
    const outcomes: Outcome[] = ['pending', 'applied', 'unconfirmed', 'check_failed', 'rejected', 'failed_restored', 'interrupted']
    api.revisions.mockResolvedValue(outcomes.map((o, i) => summary(i + 1, o)))
    const w = await mountPanel({ liveId: 99 })
    const labels = w.findAll('[data-test="history-outcome"]').map((o) => o.text())
    expect(labels).toEqual(['Pending', 'Applied', 'Unconfirmed', 'Check failed', 'Rejected', 'Failed, restored', 'Interrupted'])
    for (const o of w.findAll('[data-test="history-outcome"]')) expect(o.find('.shape').exists()).toBe(true)
  })

  it('marks the live revision and cannot restore it', async () => {
    const w = await mountPanel()
    const rows = w.findAll('[data-test="history-row"]')
    expect(rows[0].text()).toContain('Live')
    expect(rows[0].find('[data-test="history-restore"]').attributes('disabled')).toBeDefined()
    expect(rows[1].find('[data-test="history-restore"]').attributes('disabled')).toBeUndefined()
  })

  it("shows a revision's changes: the rendered file against the revision before it", async () => {
    const w = await mountPanel()
    const row = w.findAll('[data-test="history-row"]')[2]
    await row.find('[data-test="history-changes"]').trigger('click')
    await flushPromises()
    expect(api.revision).toHaveBeenCalledWith(28)
    expect(api.revision).toHaveBeenCalledWith(27)
    expect(w.find('h2').text()).toBe('Revision 28: what changed')
    await vi.waitFor(() => expect(w.find('.diff-stub').text()).toBe('rev: 27\n=>rev: 28'))
    expect(w.find('[data-test="diff-title"]').text()).toBe('Changes to panel.shoes.yaml')
    expect(w.find('[data-test="confirm"]').exists()).toBe(false)
  })

  it('compares the oldest revision with an empty file', async () => {
    api.revisions.mockResolvedValue([summary(2), summary(1)])
    const w = await mountPanel({ liveId: 2 })
    await w.findAll('[data-test="history-row"]')[1].find('[data-test="history-changes"]').trigger('click')
    await flushPromises()
    expect(api.revision).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(w.find('.diff-stub').text()).toBe('=>rev: 1'))
  })

  it('hides the secrets in a diff until Show secrets', async () => {
    api.revision.mockImplementation(async (id: number): Promise<Revision> => ({
      ...summary(id),
      custom_yaml: '',
      rendered_yaml: `- name: ss\n  protocol:\n    type: shadowsocks\n    password: pass-${id}\n`,
      managed: [],
    }))
    const w = await mountPanel()
    await w.findAll('[data-test="history-row"]')[1].find('[data-test="history-diff"]').trigger('click')
    await flushPromises()
    await vi.waitFor(() => expect(w.find('.diff-stub').exists()).toBe(true))
    expect(w.find('.diff-stub').text()).not.toContain('pass-')
    await w.get('[data-test="show-secrets"]').trigger('click')
    expect(w.find('.diff-stub').text()).toContain('pass-30')
    expect(w.find('.diff-stub').text()).toContain('pass-29')
  })

  it("lists the panel entries a revision added, changed and removed against the previous one's", async () => {
    const row = (id: number, entry: Record<string, unknown>, enabled = true) => ({ id, enabled, note: '', entry })
    const managed: Record<number, Revision['managed']> = {
      29: [row(2, { address: '0.0.0.0:1', protocol: { type: 'socks' } }), row(3, { name: 'gone', protocol: { type: 'http' } }), row(4, { name: 'same' })],
      30: [
        row(1, { name: 'edge', protocol: { type: 'http' } }),
        row(2, { address: '0.0.0.0:2', protocol: { type: 'socks' } }),
        row(4, { name: 'same' }),
        row(5, { client_group: 'nl', client_proxies: ['direct'] }),
      ],
    }
    api.revision.mockImplementation(async (id: number): Promise<Revision> => ({
      ...summary(id),
      custom_yaml: `rev: ${id}\n`,
      // What the hub renders: panel.shoes.yaml only (main.yaml's entries come first in the controller's numbering).
      rendered_yaml: id === 30 ? '# managed: 1\n- name: edge\n# managed: 2\n- address: 0.0.0.0:2\n' : '',
      managed: managed[id] ?? [],
    }))
    const w = await mountPanel()
    const first = w.findAll('[data-test="history-row"]')[0]
    await first.find('[data-test="history-changes"]').trigger('click')
    await flushPromises()
    expect(api.revision).toHaveBeenCalledWith(30)
    expect(api.revision).toHaveBeenCalledWith(29)
    const changes = w.find('dialog [data-test="history-entries"]')
    // An exit is labelled by its client_group, as the hub's own_names reads it.
    expect(changes.text()).toContain('Added: edge, nl')
    expect(changes.text()).not.toContain('#5')
    // Unnamed: `#id`. A past revision can't know main.yaml as it was, so no inbound-N.
    expect(changes.text()).toContain('Changed: #2')
    expect(changes.text()).not.toContain('inbound-')
    expect(changes.text()).toContain('Removed: gone')
    expect(changes.text()).not.toContain('same')

    // No managed changes: no list.
    api.revision.mockImplementation(async (id: number): Promise<Revision> => ({ ...summary(id), custom_yaml: '', rendered_yaml: '', managed: [] }))
    await w.get('[data-test="cancel"]').trigger('click')
    const second = w.findAll('[data-test="history-row"]')[1]
    await second.find('[data-test="history-changes"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test="history-entries"]').exists()).toBe(false)
  })

  it('says the comparison is unavailable when the previous revision fails to load', async () => {
    const w = await mountPanel()
    api.revision.mockImplementation(async (id: number): Promise<Revision> => {
      if (id === 29) throw new Error('gone')
      return { ...summary(id), custom_yaml: '', rendered_yaml: '', managed: [{ id: 1, enabled: true, note: '', entry: { name: 'edge' } }] }
    })
    const first = w.findAll('[data-test="history-row"]')[0]
    await first.find('[data-test="history-changes"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test="history-entries-unavailable"]').exists()).toBe(true)
    expect(w.find('[data-test="history-entries"]').exists()).toBe(false)
  })

  it('puts focus back on the button pressed when its dialog closes', async () => {
    // Found in the 2026-11-07 retest: the row's buttons disable themselves while the revision
    // loads, so focus fell to <body>.
    const w = mount(HistoryPanel, {
      props: { liveId: 30, blocked: false },
      attachTo: document.body,
      global: { stubs: { RouterLink: true }, provide: { [hubConfigKey as symbol]: api } },
    })
    await flushPromises()
    const row = () => w.findAll('[data-test="history-row"]')[2]
    const press = async (test: string) => {
      const el = row().get(`[data-test="${test}"]`).element as HTMLButtonElement
      el.focus()
      el.click()
      // A browser blurs it as it disables itself while the revision loads.
      el.blur()
      await flushPromises()
      return el
    }
    for (const test of ['history-changes', 'history-diff', 'history-restore']) {
      const el = await press(test)
      expect(w.find('dialog[open]').exists()).toBe(true)
      await w.get('dialog[open]').trigger('cancel')
      await flushPromises()
      expect(w.find('dialog[open]').exists()).toBe(false)
      expect(document.activeElement).toBe(el)
    }
  })

  it('diffs a revision against live in the dialog', async () => {
    const w = await mountPanel()
    await w.findAll('[data-test="history-row"]')[1].find('[data-test="history-diff"]').trigger('click')
    await flushPromises()
    expect(w.find('h2').text()).toBe('Revision 29 against live')
    // The live side is the live revision's file, without users, as every revision is.
    expect(api.revision).toHaveBeenCalledWith(30)
    await vi.waitFor(() => expect(w.find('.diff-stub').text()).toBe('rev: 30\n=>rev: 29'))
    expect(w.find('[data-test="confirm"]').exists()).toBe(false)
  })

  it('offers no comparison of the live revision with itself', async () => {
    const w = await mountPanel()
    expect(w.findAll('[data-test="history-row"]')[0].find('[data-test="history-diff"]').attributes('disabled')).toBeDefined()
  })

  it('restores only after the dialog confirms, then tells the view', async () => {
    const w = await mountPanel()
    await w.findAll('[data-test="history-row"]')[3].find('[data-test="history-restore"]').trigger('click')
    await flushPromises()
    expect(w.find('h2').text()).toBe('Restore revision 27')
    expect(api.restore).not.toHaveBeenCalled()

    await w.find('[data-test="confirm"]').trigger('click')
    await flushPromises()
    expect(api.restore).toHaveBeenCalledWith(27)
    expect(w.emitted('settled')).toHaveLength(1)
    expect((w.emitted('settled')![0][0] as ApplyResponse).status).toBe(200)
    // Success closes the dialog.
    expect(w.find('h2').exists()).toBe(false)
  })

  it('checks the revision when the restore dialog opens and shows its impact', async () => {
    let answer!: (r: CheckResult) => void
    api.check.mockImplementation(() => new Promise<CheckResult>((resolve) => (answer = resolve)))
    const w = await mountPanel()
    await w.findAll('[data-test="history-row"]')[2].find('[data-test="history-restore"]').trigger('click')
    await flushPromises()
    expect(api.check).toHaveBeenCalledWith('rev: 28\n')
    expect(w.find('.live-region').text()).toBe('Checking…')
    expect(w.find('[data-test="confirm"]').attributes('disabled')).toBeDefined()
    answer({ ok: true, problems: [], impact: { kind: 'restart', dropped: [] }, certificates: [] })
    await flushPromises()
    expect(w.find('[data-test="impact"]').text()).toBe('This change needs a full restart of shoes; every connection drops.')
    expect(w.find('[data-test="confirm"]').attributes('disabled')).toBeUndefined()
    expect(w.find('.live-region').text()).toBe('')
  })

  it('does not check for a diff', async () => {
    const w = await mountPanel()
    await w.findAll('[data-test="history-row"]')[1].find('[data-test="history-diff"]').trigger('click')
    await flushPromises()
    expect(api.check).not.toHaveBeenCalled()
    expect(w.find('[data-test="impact"]').exists()).toBe(false)
  })

  it('shows Reloading shoes… for a restore, not Checking…', async () => {
    let finish!: (r: ApplyResponse) => void
    api.restore.mockImplementation(() => new Promise<ApplyResponse>((resolve) => (finish = resolve)))
    const w = await mountPanel()
    await w.findAll('[data-test="history-row"]')[1].find('[data-test="history-restore"]').trigger('click')
    await flushPromises()
    await w.find('[data-test="confirm"]').trigger('click')
    expect(w.find('.live-region').text()).toBe('Reloading shoes…')
    finish({ status: 200 })
    await flushPromises()
  })

  it('keeps the dialog on a restore that shoes refused', async () => {
    api.restore.mockResolvedValue({ status: 409, result: { outcome: 'rejected', revision: null, problems: [], shoes_message: 'nope.' } })
    const w = await mountPanel()
    await w.findAll('[data-test="history-row"]')[1].find('[data-test="history-restore"]').trigger('click')
    await flushPromises()
    await w.find('[data-test="confirm"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test="outcome-rejected"]').text()).toContain('nope.')
  })

  it('disables Restore with a reason while the file has drifted', async () => {
    const w = await mountPanel({ blocked: true })
    const restore = w.findAll('[data-test="history-restore"]')[1]
    expect(restore.attributes('disabled')).toBeDefined()
    expect(restore.element.parentElement!.getAttribute('title')).toBe('Resolve the changed file first.')
  })

  it('shows a load error', async () => {
    api.revisions.mockRejectedValue(new Error('HTTP 500'))
    const w = await mountPanel()
    expect(w.find('[role="alert"]').text()).toContain('HTTP 500')
  })

  it('reloads the first page when the live revision changes', async () => {
    const w = await mountPanel()
    api.revisions.mockClear()
    await w.setProps({ liveId: 31 })
    await flushPromises()
    expect(api.revisions).toHaveBeenCalledTimes(1)
  })
})
