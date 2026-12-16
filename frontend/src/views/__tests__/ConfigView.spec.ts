import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shallowRef } from 'vue'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { ApplyResponse } from '../../composables/useHubConfig'
import type { CheckResult, ConfigView as HubConfigView } from '../../types/hub'
import { clearDraft, loadDraft, saveDraft } from '../../lib/config-draft'
import { forgetHubHealth, noteHubHealth } from '../../lib/hub-health'
import { useSessionStore } from '../../stores/session'

const LIVE_ID = 7
const LIVE_TEXT = '- address: 0.0.0.0:8388\n  protocol:\n    type: shadowsocks\n    name: main\n'
const MAIN_YAML = '- address: 127.0.0.1:9090\n  type: controller\n  secret: ••••••\n'

const hub = vi.hoisted(() => ({
  load: vi.fn(),
  check: vi.fn(),
  schema: vi.fn(),
  apply: vi.fn(),
  resolveDrift: vi.fn(),
  revisions: vi.fn(),
  revision: vi.fn(),
  restore: vi.fn(),
  noteDrift: vi.fn(),
}))
const copy = vi.hoisted(() => ({ copyText: vi.fn() }))
vi.mock('../../lib/clipboard', () => copy)
const view = shallowRef<HubConfigView | null>(null)
const loading = shallowRef(false)
const error = shallowRef<string | null>(null)
vi.mock('../../composables/useHubConfig', () => ({
  useHubConfig: () => ({ view, etag: shallowRef('"7"'), loading, error, ...hub }),
}))

// CodeMirror's diff can't lay out in jsdom.
vi.mock('../../components/config/DiffView.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ props: { base: String, next: String, label: String }, setup: (p) => () => h('pre', { class: 'diff-stub' }, `${p.base}=>${p.next}`) }) }
})

// The real editor is CodeMirror, which jsdom can't lay out: a textarea stands in.
vi.mock('../../components/config/YamlEditor.vue', async () => {
  const { defineComponent, h, onMounted } = await import('vue')
  return {
    default: defineComponent({
      name: 'YamlEditor',
      props: { modelValue: String, readonly: Boolean, problems: Array, schema: Object, names: Array },
      emits: ['update:modelValue', 'ready'],
      setup(props, { emit, expose }) {
        expose({ focusLine: () => {} })
        onMounted(() => emit('ready'))
        return () =>
          h('textarea', {
            class: 'editor-stub',
            value: props.modelValue,
            readonly: props.readonly,
            onInput: (e: Event) => emit('update:modelValue', (e.target as HTMLTextAreaElement).value),
          })
      },
    }),
  }
})

import ConfigView from '../ConfigView.vue'

function liveView(): HubConfigView {
  return {
    live: { id: LIVE_ID, created_at: Math.floor(Date.now() / 1000) - 180, actor: 'admin', message: '', outcome: 'applied', shoes_message: null, restored_from: null },
    custom_yaml: LIVE_TEXT,
    managed: [],
    rendered_yaml: MAIN_YAML + LIVE_TEXT,
    main_yaml: MAIN_YAML,
    drift: false,
    schema_version: '0.3.7',
  }
}

function stubWidth(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => {
    const max = /max-width:\s*(\d+)px/.exec(query)
    return {
      matches: max ? width <= Number(max[1]) : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }
  })
}

/** Waits for `ok`: the editor text's kinds come in with a lazy import. */
async function until(ok: () => boolean) {
  for (let i = 0; i < 100 && !ok(); i++) {
    await flushPromises()
    await new Promise((r) => setTimeout(r, 5))
  }
  expect(ok()).toBe(true)
}

async function mountView() {
  const w = mount(ConfigView, { global: { stubs: { RouterLink: true } } })
  await flushPromises()
  await flushPromises()
  return w
}

enableAutoUnmount(afterEach)
beforeEach(() => {
  setActivePinia(createPinia())
  view.value = null
  loading.value = false
  error.value = null
  hub.load.mockReset().mockImplementation(async () => {
    view.value = liveView()
  })
  hub.check.mockReset().mockResolvedValue({ ok: true, problems: [], impact: { kind: 'reload', dropped: [] }, certificates: [] } satisfies CheckResult)
  hub.schema.mockReset().mockResolvedValue({ type: 'array' })
  hub.apply.mockReset()
  hub.resolveDrift.mockReset()
  hub.revisions.mockReset().mockResolvedValue([])
  hub.revision.mockReset()
  hub.restore.mockReset()
  copy.copyText.mockReset().mockResolvedValue(true)
  clearDraft(LIVE_ID)
  clearDraft(LIVE_ID + 1)
  clearDraft(LIVE_ID + 2)
  stubWidth(1280)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  clearDraft(LIVE_ID)
  clearDraft(LIVE_ID + 1)
  clearDraft(LIVE_ID + 2)
})

describe('ConfigView', () => {
  it('links to the Listeners page when the hub offers forms', async () => {
    expect((await mountView()).find('[data-test="manage-listeners"]').exists()).toBe(false)
    useSessionStore().features = ['config-apply', 'forms-listeners']
    const w = await mountView()
    await until(() => w.find('[data-test="manage-listeners"]').exists())
  })

  it('links to each page whose feature is offered and whose kinds the editor holds', async () => {
    const PAGES = ['listeners', 'exits', 'routing', 'certificates', 'global']
    const links = (w: Awaited<ReturnType<typeof mountView>>) => PAGES.filter((p) => w.find(`[data-test="manage-${p}"]`).exists())
    useSessionStore().features = ['config-apply', ...PAGES.map((p) => `forms-${p}`)]
    // Only a listener in the text: only Listeners.
    let w = await mountView()
    await until(() => links(w).length > 0)
    expect(links(w)).toEqual(['listeners'])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // A row of every page's kinds, as the operator types them.
    const every = [
      '- client_group: nl\n  client_proxies: [direct]',
      '- dns_group: d\n  dns_servers: [system]',
      '- pem: ca\n  path: ca.crt',
      '- cache_file_path: picks.json',
    ].join('\n')
    await w.get('.editor-stub').setValue(`${LIVE_TEXT}${every}\n`)
    vi.advanceTimersByTime(800)
    vi.useRealTimers()
    await until(() => links(w).length === PAGES.length)
    expect(links(w)).toEqual(PAGES)
    // A page the hub doesn't offer gets no link, whatever the text holds.
    useSessionStore().features = ['config-apply', 'forms-listeners', 'forms-routing']
    view.value = null
    hub.load.mockImplementation(async () => {
      view.value = { ...liveView(), custom_yaml: `${LIVE_TEXT}${every}\n` }
    })
    w = await mountView()
    await until(() => links(w).length > 0)
    expect(links(w)).toEqual(['listeners', 'routing'])
    // A rule-set group alone is the Routing page's too.
    view.value = null
    hub.load.mockImplementation(async () => {
      view.value = { ...liveView(), custom_yaml: `${LIVE_TEXT}- rule_source_group: lists\n  rules: [ads.srs]\n` }
    })
    w = await mountView()
    await until(() => links(w).includes('routing'))
    expect(links(w)).toEqual(['listeners', 'routing'])
  })

  it('loads the live custom text into an editable editor', async () => {
    const w = await mountView()
    const editor = w.find('.editor-stub')
    expect((editor.element as HTMLTextAreaElement).value).toBe(LIVE_TEXT)
    expect(editor.attributes('readonly')).toBeUndefined()
    expect(w.text()).toContain('Revision 7')
  })

  it('checks once, 800 ms after the last keystroke', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = await mountView()
    hub.check.mockClear()

    const editor = w.find('.editor-stub')
    await editor.setValue(`${LIVE_TEXT}#a`)
    vi.advanceTimersByTime(500)
    await editor.setValue(`${LIVE_TEXT}#ab`)
    vi.advanceTimersByTime(799)
    expect(hub.check).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(hub.check).toHaveBeenCalledTimes(1)
    expect(hub.check).toHaveBeenCalledWith(`${LIVE_TEXT}#ab`)
  })

  it('shows the problems a check returns', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    hub.check.mockResolvedValue({ ok: false, problems: [{ source: 'shoes', line: 4, entry: 0, message: "duplicate name 'main'" }], impact: null, certificates: [] })
    const w = await mountView()
    await w.find('.editor-stub').setValue(`${LIVE_TEXT}#x`)
    vi.advanceTimersByTime(800)
    await flushPromises()
    expect(w.find('[role="tab"][aria-selected="true"]').text()).toContain('Custom YAML')
    expect(w.find('[data-test="tab-problems"]').text()).toBe('1 problem')
    expect(w.find('[data-test="problem-line"]').text()).toContain("duplicate name 'main'")
  })

  it('saves a draft a second after a change, and drops it when the text is back to live', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = await mountView()
    const editor = w.find('.editor-stub')
    await editor.setValue(`${LIVE_TEXT}# draft`)
    vi.advanceTimersByTime(999)
    expect(loadDraft(LIVE_ID)).toBeNull()
    vi.advanceTimersByTime(1)
    expect(loadDraft(LIVE_ID)).toBe(`${LIVE_TEXT}# draft`)
    expect(w.find('[data-test="draft-badge"]').exists()).toBe(true)

    await editor.setValue(LIVE_TEXT)
    vi.advanceTimersByTime(1000)
    expect(loadDraft(LIVE_ID)).toBeNull()
    expect(w.find('[data-test="draft-badge"]').exists()).toBe(false)
  })

  it('saves a pending draft when the view unmounts before the save fires', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = await mountView()
    await w.find('.editor-stub').setValue(`${LIVE_TEXT}# leaving`)
    vi.advanceTimersByTime(300)
    w.unmount()
    expect(loadDraft(LIVE_ID)).toBe(`${LIVE_TEXT}# leaving`)
  })

  it('does not overwrite an offered draft when it unmounts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    saveDraft(LIVE_ID, `${LIVE_TEXT}# from yesterday\n`)
    const w = await mountView()
    await w.find('.editor-stub').setValue(`${LIVE_TEXT}# typed`)
    w.unmount()
    expect(loadDraft(LIVE_ID)).toBe(`${LIVE_TEXT}# from yesterday\n`)
  })

  it('ignores a check that answers after it unmounts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = await mountView()
    let answer!: (r: CheckResult) => void
    hub.check.mockImplementationOnce(() => new Promise<CheckResult>((resolve) => (answer = resolve)))
    await w.find('.editor-stub').setValue(`${LIVE_TEXT}#late`)
    vi.advanceTimersByTime(800)
    const vm = w.vm as unknown as { problems: unknown[]; checkState: string }
    w.unmount()
    answer({ ok: false, problems: [{ source: 'shoes', line: 1, entry: 0, message: 'late' }], impact: null, certificates: [] })
    await flushPromises()
    expect(vm.problems).toEqual([])
    expect(vm.checkState).toBe('checking')
  })

  it('offers a draft for the live revision on mount and restores it', async () => {
    saveDraft(LIVE_ID, `${LIVE_TEXT}# from yesterday\n`)
    const w = await mountView()
    const banner = w.find('[data-test="draft-banner"]')
    expect(banner.exists()).toBe(true)
    const buttons = banner.findAll('button').map((b) => b.text())
    expect(buttons).toEqual(['Restore draft', 'Discard'])

    await banner.findAll('button')[0].trigger('click')
    expect((w.find('.editor-stub').element as HTMLTextAreaElement).value).toBe(`${LIVE_TEXT}# from yesterday\n`)
    expect(w.find('[data-test="draft-banner"]').exists()).toBe(false)
  })

  it('asks before discarding a draft', async () => {
    saveDraft(LIVE_ID, `${LIVE_TEXT}# from yesterday\n`)
    const w = await mountView()
    await w.find('[data-test="draft-banner"]').findAll('button')[1].trigger('click')
    // Nothing is gone until the second step.
    expect(loadDraft(LIVE_ID)).not.toBeNull()
    const confirm = w.find('[data-test="draft-confirm"]')
    expect(confirm.text()).toContain('Discard the draft?')

    const [discard, keep] = confirm.findAll('button')
    expect(keep.text()).toBe('Keep it')
    await keep.trigger('click')
    expect(w.find('[data-test="draft-banner"]').findAll('button').map((b) => b.text())).toEqual(['Restore draft', 'Discard'])

    await w.find('[data-test="draft-banner"]').findAll('button')[1].trigger('click')
    await w.find('[data-test="draft-confirm"]').findAll('button')[0].trigger('click')
    expect(discard.text()).toBe('Discard draft')
    expect(loadDraft(LIVE_ID)).toBeNull()
    expect(w.find('[data-test="draft-banner"]').exists()).toBe(false)
    expect((w.find('.editor-stub').element as HTMLTextAreaElement).value).toBe(LIVE_TEXT)
  })

  it('ignores a stored draft that matches the live text', async () => {
    saveDraft(LIVE_ID, LIVE_TEXT)
    const w = await mountView()
    expect(w.find('[data-test="draft-banner"]').exists()).toBe(false)
  })

  it('is read-only with a note on a phone', async () => {
    stubWidth(375)
    const w = await mountView()
    expect(w.find('.editor-stub').attributes('readonly')).toBeDefined()
    expect(w.find('[data-test="phone-note"]').text()).toBe('Use a larger screen to edit. On a phone the config is read-only.')
  })

  it('is editable at 768 px', async () => {
    stubWidth(768)
    const w = await mountView()
    expect(w.find('.editor-stub').attributes('readonly')).toBeUndefined()
    expect(w.find('[data-test="phone-note"]').exists()).toBe(false)
  })

  it('opens on the editor when there is custom YAML, else on the running config', async () => {
    const w = await mountView()
    expect(w.find('[role="tab"][aria-selected="true"]').text()).toBe('Custom YAML')
    expect(w.get('[data-test="editor-intro"]').text()).toContain('Written at the end of panel.shoes.yaml')

    hub.load.mockImplementation(async () => {
      view.value = { ...liveView(), custom_yaml: '', rendered_yaml: '' }
    })
    const empty = await mountView()
    expect(empty.find('[role="tab"][aria-selected="true"]').text()).toBe('Running config')
    expect(empty.get('[data-test="editor-intro"]').text()).toContain('No custom YAML.')
  })

  it('opens on the editor when a draft is offered', async () => {
    hub.load.mockImplementation(async () => {
      view.value = { ...liveView(), custom_yaml: '' }
    })
    saveDraft(LIVE_ID, '- name: draft\n')
    const w = await mountView()
    expect(w.find('[role="tab"][aria-selected="true"]').text()).toBe('Custom YAML')
  })

  it('moves between its views with the arrow keys', async () => {
    const w = await mountView()
    const tabs = () => w.findAll('[role="tab"]')
    await tabs()[1].trigger('keydown', { key: 'ArrowRight' })
    expect(tabs()[2].attributes('aria-selected')).toBe('true')
    expect(w.get('#config-panel-history').isVisible()).toBe(true)
    await tabs()[2].trigger('keydown', { key: 'Home' })
    expect(tabs()[0].attributes('aria-selected')).toBe('true')
  })

  it('shows the running panel.shoes.yaml with its secrets hidden until Show secrets', async () => {
    useSessionStore().features = ['forms-listeners']
    hub.load.mockImplementation(async () => {
      view.value = {
        ...liveView(),
        custom_yaml: '',
        managed: [
          { id: 2, enabled: true, note: '', entry: { name: 'ss', address: '0.0.0.0:8388', protocol: { type: 'shadowsocks', password: 'hunter22' } } },
          { id: 3, enabled: false, note: '', entry: { name: 'old', address: '0.0.0.0:1080', protocol: { type: 'socks' } } },
          { id: 4, enabled: true, note: '', entry: { global_settings: { max_connections: 100 } } },
          { id: 5, enabled: true, note: '', entry: { cache_file_path: 'selections.json' } },
        ],
        rendered_yaml: '# managed: 2\n- name: ss\n  address: 0.0.0.0:8388\n  protocol:\n    type: shadowsocks\n    password: hunter22\n',
      }
    })
    const w = await mountView()
    await until(() => w.find('[data-test="running-text"]').exists())
    const text = () => w.get('[data-test="running-text"]').text()
    expect(text()).toContain('type: shadowsocks')
    expect(text()).not.toContain('hunter22')
    expect(text()).toContain('[hidden 1]')
    await w.get('[data-test="running-secrets"]').trigger('click')
    expect(text()).toContain('password: hunter22')
    const listeners = w.get('[data-test="running-group-listeners"]').text()
    expect(listeners).toContain('ss')
    expect(listeners).toContain('old')
    expect(listeners).toContain('off, not written')
    // The Global page's two have no name of their own.
    const unnamed = w.get('[data-test="running-group-global"]').text()
    expect(unnamed).toContain('Limits')
    expect(unnamed).toContain('Selection cache')
    expect(w.get('[data-test="running-group-custom"]').text()).toContain('None')
    await w.get('[data-test="running-edit-custom"]').trigger('click')
    expect(w.find('[role="tab"][aria-selected="true"]').text()).toBe('Custom YAML')
  })

  it('shows main.yaml read-only with the secret redacted', async () => {
    const w = await mountView()
    await w.get('[data-test="tab-running"]').trigger('click')
    await w.get('[data-test="running-file-main"]').trigger('click')
    expect(w.get('[data-test="running-file-main"]').attributes('aria-pressed')).toBe('true')
    const pre = w.get('#config-panel-running pre').text()
    expect(pre).toContain('type: controller')
    expect(pre).toContain('secret: Secret hidden')
    expect(w.find('#config-panel-running textarea').exists()).toBe(false)
  })

  it('shows the load error', async () => {
    hub.load.mockImplementation(async () => {
      error.value = 'HTTP 502'
    })
    const w = await mountView()
    expect(w.find('[role="alert"]').text()).toContain('HTTP 502')
    expect(w.find('.editor-stub').exists()).toBe(false)
  })
})

describe('ConfigView review and apply', () => {
  const EDITED = `${LIVE_TEXT}# edited\n`
  const applied = (id: number): ApplyResponse => ({
    status: 200,
    result: {
      outcome: 'applied',
      revision: { id, created_at: 1, actor: 'admin', message: '', outcome: 'applied', shoes_message: null, restored_from: null },
      problems: [],
      shoes_message: null,
    },
  })
  const result = (status: 409 | 202, outcome: string, shoes_message: string | null = null, problems: never[] = []): ApplyResponse =>
    ({ status, result: { outcome, revision: null, problems, shoes_message } }) as ApplyResponse

  /** Move the live revision the way a successful write does. */
  function advanceLive(id: number, custom: string) {
    hub.load.mockImplementation(async () => {
      view.value = { ...liveView(), live: { ...liveView().live!, id }, custom_yaml: custom }
    })
  }

  async function edit(w: Awaited<ReturnType<typeof mountView>>, value = EDITED) {
    await w.find('.editor-stub').setValue(value)
  }
  async function openDialog(w: Awaited<ReturnType<typeof mountView>>) {
    await w.find('[data-test="apply"]').trigger('click')
    await flushPromises()
  }
  async function confirm(w: Awaited<ReturnType<typeof mountView>>) {
    await w.find('[data-test="confirm"]').trigger('click')
    await flushPromises()
  }

  it('disables Apply with a reason while the text equals the live custom text', async () => {
    const w = await mountView()
    const apply = w.find('[data-test="apply"]')
    expect(apply.attributes('disabled')).toBeDefined()
    expect(apply.element.parentElement!.getAttribute('title')).toBe('There are no changes to apply.')
    await edit(w)
    expect(w.find('[data-test="apply"]').attributes('disabled')).toBeUndefined()
  })

  it('keeps Apply and the check with the editor: the other tabs have neither', async () => {
    const w = await mountView()
    await edit(w)
    const panelOf = (test: string) => w.get(`[data-test="${test}"]`).element.closest('[role="tabpanel"]')?.getAttribute('aria-labelledby')
    expect(panelOf('apply')).toBe('config-tab-custom')
    expect(panelOf('draft-badge')).toBe('config-tab-custom')
    expect(w.findAll('.strip button')).toHaveLength(0)
    // What runs now stays in view above every tab.
    expect(w.get('.strip').element.closest('[role="tabpanel"]')).toBeNull()
  })

  it('shows why Apply is off as text, linked with aria-describedby', async () => {
    const w = await mountView()
    const reason = w.find('[data-test="apply-reason"]')
    expect(reason.text()).toBe('There are no changes to apply.')
    expect(w.find('[data-test="apply"]').attributes('aria-describedby')).toBe(reason.attributes('id'))
    await edit(w)
    expect(w.find('[data-test="apply-reason"]').exists()).toBe(false)
    expect(w.find('[data-test="apply"]').attributes('aria-describedby')).toBeUndefined()
  })

  it('has no Apply on a phone, where the editor is read-only and says why', async () => {
    stubWidth(375)
    const w = await mountView()
    expect(w.find('[data-test="apply"]').exists()).toBe(false)
    expect(w.find('[data-test="phone-note"]').exists()).toBe(true)
  })

  it('marks a draft on the Custom YAML tab only from the other tabs', async () => {
    const w = await mountView()
    await edit(w)
    const tab = w.get('[data-test="tab-custom"]')
    expect(tab.text()).not.toContain('Draft')
    await w.get('[data-test="tab-history"]').trigger('click')
    expect(tab.text()).toContain('Draft')
  })

  it('passes on drift that /status reports while the page is open', async () => {
    await mountView()
    noteHubHealth({ config: { drift: true } })
    await flushPromises()
    expect(hub.noteDrift).toHaveBeenCalledWith(true)
    forgetHubHealth()
  })

  it('disables Apply while drift is unresolved, and shows the banner', async () => {
    hub.load.mockImplementation(async () => {
      view.value = { ...liveView(), drift: true }
    })
    const w = await mountView()
    await edit(w)
    expect(w.find('[data-test="drift-banner"]').exists()).toBe(true)
    expect(w.find('[data-test="apply"]').attributes('disabled')).toBeDefined()
    expect(w.find('[data-test="apply"]').element.parentElement!.getAttribute('title')).toBe('Resolve the changed file first.')
  })

  it('disables Apply while a check runs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = await mountView()
    await edit(w)
    let answer!: (r: CheckResult) => void
    hub.check.mockImplementationOnce(() => new Promise<CheckResult>((resolve) => (answer = resolve)))
    vi.advanceTimersByTime(800)
    await flushPromises()
    expect(w.find('[data-test="apply"]').attributes('disabled')).toBeDefined()
    answer({ ok: true, problems: [], impact: null, certificates: [] })
    await flushPromises()
    expect(w.find('[data-test="apply"]').attributes('disabled')).toBeUndefined()
  })

  it('stays in the editor with the problems when the check fails, and opens no dialog', async () => {
    const w = await mountView()
    await edit(w)
    hub.check.mockResolvedValue({ ok: false, problems: [{ source: 'shoes', line: 2, entry: 0, message: 'bad' }], impact: null, certificates: [] })
    await openDialog(w)
    expect(w.find('dialog h2').exists()).toBe(false)
    expect(w.find('[data-test="problem-line"]').text()).toContain('bad')
    expect(hub.apply).not.toHaveBeenCalled()
  })

  it('returns focus to Apply when the review closes, and to the heading once nothing is left to apply', async () => {
    // Found in the 2026-11-07 retest: Apply disables itself while it checks, so the dialog had
    // no opener and focus fell to <body> on Escape and after an apply.
    const w = mount(ConfigView, { attachTo: document.body, global: { stubs: { RouterLink: true } } })
    await flushPromises()
    await flushPromises()
    await edit(w)
    const apply = () => w.get('[data-test="apply"]').element as HTMLButtonElement
    const open = async () => {
      apply().focus()
      apply().click()
      // A browser blurs it as it disables itself for the check.
      apply().blur()
      await flushPromises()
      expect(w.find('dialog[open]').exists()).toBe(true)
    }
    await open()
    await w.get('dialog[open]').trigger('cancel')
    await flushPromises()
    expect(document.activeElement).toBe(apply())
    await open()
    hub.apply.mockImplementation(async () => {
      advanceLive(LIVE_ID + 1, EDITED)
      await hub.load()
      return applied(LIVE_ID + 1)
    })
    await confirm(w)
    await flushPromises()
    expect(w.find('dialog[open]').exists()).toBe(false)
    expect(apply().disabled).toBe(true)
    expect(document.activeElement).toBe(w.get('.page-title').element)
  })

  it('moves focus to the heading when the dialog stays on an outcome', async () => {
    const w = mount(ConfigView, { attachTo: document.body, global: { stubs: { RouterLink: true } } })
    await flushPromises()
    await flushPromises()
    await edit(w)
    await openDialog(w)
    hub.apply.mockResolvedValue(result(409, 'rejected', 'port in use.'))
    const confirmButton = w.get('[data-test="confirm"]').element as HTMLButtonElement
    confirmButton.focus()
    await confirm(w)
    await flushPromises()
    expect(w.find('[data-test="outcome-rejected"]').exists()).toBe(true)
    expect(document.activeElement).toBe(w.get('dialog[open] .review-title').element)
  })

  it('opens the dialog with the live and edited custom text and the impact', async () => {
    const w = await mountView()
    await edit(w)
    await openDialog(w)
    expect(w.find('dialog h2').text()).toBe('Review and apply')
    expect(w.find('.diff-stub').text()).toBe(`${LIVE_TEXT.trimEnd()}\n=>${EDITED.trimEnd()}`)
    expect(w.find('[data-test="impact"]').text()).toContain('Applying reloads shoes.')
  })

  it('applies, closes the dialog, announces it and clears the draft', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = await mountView()
    await edit(w)
    vi.advanceTimersByTime(1000)
    await flushPromises()
    expect(loadDraft(LIVE_ID)).toBe(EDITED)
    await openDialog(w)
    hub.apply.mockImplementation(async () => {
      advanceLive(LIVE_ID + 1, EDITED)
      await hub.load()
      return applied(LIVE_ID + 1)
    })
    await w.find('[data-test="message"]').setValue('why')
    await confirm(w)

    expect(hub.apply).toHaveBeenCalledWith(EDITED, 'why')
    expect(w.find('dialog h2').exists()).toBe(false)
    expect(w.find('[data-test="notice"]').text()).toBe('Applied revision 8. shoes confirmed it.')
    expect(loadDraft(LIVE_ID)).toBeNull()
    expect(w.find('[data-test="draft-badge"]').exists()).toBe(false)
    // The notice goes away by itself.
    vi.advanceTimersByTime(6000)
    await flushPromises()
    expect(w.find('[data-test="notice"]').text()).toBe('')
  })

  it('says "Nothing changed." for an unchanged apply', async () => {
    const w = await mountView()
    await edit(w)
    await openDialog(w)
    hub.apply.mockResolvedValue({ status: 200, result: { outcome: 'unchanged', revision: null, problems: [], shoes_message: null } })
    await confirm(w)
    expect(w.find('[data-test="notice"]').text()).toBe('Nothing changed.')
  })

  it('walks the phases from checking to reloading to done', async () => {
    const w = await mountView()
    await edit(w)
    await openDialog(w)
    let finishCheck!: (r: CheckResult) => void
    let finishApply!: (r: ApplyResponse) => void
    hub.check.mockImplementationOnce(() => new Promise<CheckResult>((resolve) => (finishCheck = resolve)))
    hub.apply.mockImplementationOnce(() => new Promise<ApplyResponse>((resolve) => (finishApply = resolve)))
    await w.find('[data-test="confirm"]').trigger('click')
    expect(w.findAll('.live-region').at(-1)!.text()).toBe('Checking…')
    finishCheck({ ok: true, problems: [], impact: null, certificates: [] })
    await flushPromises()
    expect(w.findAll('.live-region').at(-1)!.text()).toBe('Reloading shoes…')
    finishApply(result(409, 'rejected', 'no.'))
    await flushPromises()
    expect(w.find('[data-test="outcome-rejected"]').exists()).toBe(true)
  })

  it('shows unconfirmed with the Logs link and keeps the text', async () => {
    const w = await mountView()
    await edit(w)
    await openDialog(w)
    hub.apply.mockResolvedValue(result(202, 'unconfirmed'))
    await confirm(w)
    expect(w.find('[data-test="outcome-unconfirmed"]').text()).toContain("shoes didn't confirm within 30 s.")
    expect(w.find('[data-test="open-logs"]').exists()).toBe(true)
  })

  it('re-runs the confirm-time check once when a newer check superseded it', async () => {
    const w = await mountView()
    await edit(w)
    await openDialog(w)
    hub.check
      .mockRejectedValueOnce(new DOMException('Superseded', 'AbortError'))
      .mockResolvedValueOnce({ ok: true, problems: [], impact: { kind: 'restart', dropped: [] }, certificates: [] })
    hub.apply.mockResolvedValue(result(409, 'rejected', 'no.'))
    await confirm(w)
    expect(hub.apply).toHaveBeenCalledTimes(1)
    expect(w.find('[data-test="request-error"]').exists()).toBe(false)
    expect(w.find('[data-test="outcome-rejected"]').exists()).toBe(true)
  })

  it('re-runs a superseded confirm-time check up to three times', async () => {
    const w = await mountView()
    await edit(w)
    await openDialog(w)
    const superseded = () => new DOMException('Superseded', 'AbortError')
    hub.check
      .mockRejectedValueOnce(superseded())
      .mockRejectedValueOnce(superseded())
      .mockResolvedValueOnce({ ok: true, problems: [], impact: { kind: 'reload', dropped: [] }, certificates: [] })
    hub.apply.mockResolvedValue(result(409, 'rejected', 'no.'))
    await confirm(w)
    expect(hub.apply).toHaveBeenCalledTimes(1)
    expect(w.find('[data-test="outcome-rejected"]').exists()).toBe(true)
  })

  it('says the check was interrupted when it was superseded three times and nothing newer is in flight', async () => {
    const w = await mountView()
    await edit(w)
    await openDialog(w)
    hub.check.mockReset().mockRejectedValue(new DOMException('Superseded by a newer check', 'AbortError'))
    await confirm(w)
    expect(hub.check).toHaveBeenCalledTimes(3)
    expect(hub.apply).not.toHaveBeenCalled()
    const note = w.find('[data-test="request-error"]').text()
    expect(note).toBe('The check was interrupted. Try again.')
    expect(note).not.toContain('The request failed')
  })

  it('keeps checking and waits for the newest in-flight check after three supersessions', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = await mountView()
    await edit(w)
    await openDialog(w)
    // A check from the view itself (an edit behind the dialog) is in flight and keeps replacing the confirm-time one.
    let finishNewer!: (r: CheckResult) => void
    hub.check.mockReset().mockImplementationOnce(() => new Promise<CheckResult>((resolve) => (finishNewer = resolve)))
    await w.find('.editor-stub').setValue(`${EDITED}#more`)
    vi.advanceTimersByTime(800)
    hub.check.mockRejectedValueOnce(new DOMException('Superseded', 'AbortError'))
    hub.check.mockRejectedValueOnce(new DOMException('Superseded', 'AbortError'))
    hub.check.mockRejectedValueOnce(new DOMException('Superseded', 'AbortError'))
    hub.check.mockResolvedValueOnce({ ok: true, problems: [], impact: { kind: 'reload', dropped: [] }, certificates: [] })
    hub.apply.mockResolvedValue(result(409, 'rejected', 'no.'))
    await confirm(w)
    expect(hub.check).toHaveBeenCalledTimes(4)
    expect(w.find('[data-test="request-error"]').exists()).toBe(false)
    expect(w.findAll('.live-region').at(-1)!.text()).toBe('Checking…')
    expect(hub.apply).not.toHaveBeenCalled()
    finishNewer({ ok: true, problems: [], impact: null, certificates: [] })
    await flushPromises()
    expect(w.find('[data-test="request-error"]').exists()).toBe(false)
    expect(hub.apply).toHaveBeenCalledTimes(1)
    expect(w.find('[data-test="outcome-rejected"]').exists()).toBe(true)
  })

  it('shows the new impact when the confirm-time check changed it', async () => {
    const w = await mountView()
    await edit(w)
    await openDialog(w)
    expect(w.find('[data-test="impact"]').text()).toContain('Applying reloads shoes.')
    let finishApply!: (r: ApplyResponse) => void
    hub.check.mockResolvedValueOnce({ ok: true, problems: [], impact: { kind: 'restart', dropped: ['main'] } })
    hub.apply.mockImplementationOnce(() => new Promise<ApplyResponse>((resolve) => (finishApply = resolve)))
    await w.find('[data-test="confirm"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test="impact"]').text()).toContain('full restart')
    finishApply(result(409, 'rejected', 'x.'))
    await flushPromises()
  })

  it('keeps the text and the draft when shoes refused the reload', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = await mountView()
    await edit(w)
    vi.advanceTimersByTime(1000)
    await flushPromises()
    await openDialog(w)
    hub.apply.mockResolvedValue(result(409, 'rejected', 'port in use.'))
    await confirm(w)
    expect(w.find('[data-test="outcome-rejected"]').text()).toContain('port in use.')
    await w.find('[data-test="close"]').trigger('click')
    expect((w.find('.editor-stub').element as HTMLTextAreaElement).value).toBe(EDITED)
    expect(loadDraft(LIVE_ID)).toBe(EDITED)
  })

  it('returns to the editor with the problems when the check refused the apply', async () => {
    const w = await mountView()
    await edit(w)
    await openDialog(w)
    const problems = [{ source: 'shoes', line: 3, entry: 0, message: "duplicate name 'main'" }] as never[]
    hub.apply.mockResolvedValue(result(409, 'check_failed', null, problems))
    await confirm(w)
    expect(w.find('[data-test="outcome-checkFailed"]').exists()).toBe(true)
    await w.find('[data-test="close"]').trigger('click')
    expect(w.find('dialog h2').exists()).toBe(false)
    expect((w.find('.editor-stub').element as HTMLTextAreaElement).value).toBe(EDITED)
    // From any tab, back to the editor with its problems beside it.
    expect(w.find('[role="tab"][aria-selected="true"]').text()).toContain('Custom YAML')
    expect(w.find('.side-card').text()).toContain('Problems (1)')
    expect(w.find('[data-test="problem-line"]').text()).toContain("duplicate name 'main'")
  })

  it('shows the problems of a 422 and closes the dialog', async () => {
    const w = await mountView()
    await edit(w)
    await openDialog(w)
    hub.apply.mockResolvedValue({ status: 422, problems: [{ source: 'yaml', line: 1, entry: null, message: 'bad indent' }] })
    await confirm(w)
    expect(w.find('dialog h2').exists()).toBe(false)
    expect(w.find('[data-test="problem-line"]').text()).toContain('bad indent')
  })

  it('on 412 shows the stale copy; Load it keeps the user text as a draft on the new revision', async () => {
    const w = await mountView()
    await edit(w)
    await openDialog(w)
    hub.apply.mockResolvedValue({ status: 412, live: LIVE_ID + 2, message: 'stale' })
    await confirm(w)
    expect(w.find('[data-test="outcome-stale"]').text()).toBe('Someone applied revision 9 while you were editing.')

    const theirs = `${LIVE_TEXT}# theirs\n`
    advanceLive(LIVE_ID + 2, theirs)
    await w.find('[data-test="load-live"]').trigger('click')
    await flushPromises()
    expect(w.find('dialog h2').exists()).toBe(false)
    expect((w.find('.editor-stub').element as HTMLTextAreaElement).value).toBe(theirs)
    expect(loadDraft(LIVE_ID + 2)).toBe(EDITED)
    expect(w.find('[data-test="draft-banner"]').exists()).toBe(true)
    // "Restore draft" brings the user's text back.
    await w.find('[data-test="draft-banner"]').findAll('button')[0].trigger('click')
    expect((w.find('.editor-stub').element as HTMLTextAreaElement).value).toBe(EDITED)
  })

  it('on 412, Copy my text puts the editor text on the clipboard', async () => {
    const w = await mountView()
    await edit(w)
    await openDialog(w)
    hub.apply.mockResolvedValue({ status: 412, live: LIVE_ID + 1 })
    await confirm(w)
    await w.find('[data-test="copy-mine"]').trigger('click')
    await flushPromises()
    expect(copy.copyText).toHaveBeenCalledWith(EDITED)
  })

  it('on 423 closes the dialog and shows the drift banner', async () => {
    const w = await mountView()
    await edit(w)
    await openDialog(w)
    hub.apply.mockResolvedValue({ status: 423, message: 'drift' })
    hub.load.mockImplementation(async () => {
      view.value = { ...liveView(), drift: true }
    })
    await confirm(w)
    expect(w.find('dialog h2').exists()).toBe(false)
    expect(w.find('[data-test="drift-banner"]').exists()).toBe(true)
    expect(w.find('[data-test="apply"]').attributes('disabled')).toBeDefined()
  })

  it('shows a request error in the dialog and lets the user retry', async () => {
    const w = await mountView()
    await edit(w)
    await openDialog(w)
    hub.apply.mockRejectedValueOnce(new Error('HTTP 502'))
    await confirm(w)
    expect(w.find('[data-test="request-error"]').text()).toContain('HTTP 502')
    hub.apply.mockResolvedValueOnce(applied(LIVE_ID + 1))
    advanceLive(LIVE_ID + 1, EDITED)
    await confirm(w)
    expect(w.find('dialog h2').exists()).toBe(false)
  })

  it('resolves drift by importing, then follows the live text', async () => {
    const disk = `${LIVE_TEXT}# from disk\n`
    hub.load.mockImplementation(async () => {
      view.value = { ...liveView(), drift: true }
    })
    const w = await mountView()
    hub.resolveDrift.mockImplementation(async () => {
      view.value = { ...liveView(), custom_yaml: disk, live: { ...liveView().live!, id: LIVE_ID + 1 } }
      return applied(LIVE_ID + 1)
    })
    await w.find('[data-test="drift-import"]').trigger('click')
    await flushPromises()
    expect(hub.resolveDrift).toHaveBeenCalledWith('import')
    expect(w.find('[data-test="drift-banner"]').exists()).toBe(false)
    expect((w.find('.editor-stub').element as HTMLTextAreaElement).value).toBe(disk)
  })

  it('keeps the banner and says why when shoes refuses the imported file', async () => {
    hub.load.mockImplementation(async () => {
      view.value = { ...liveView(), drift: true }
    })
    const w = await mountView()
    hub.resolveDrift.mockResolvedValue({
      status: 409,
      result: {
        outcome: 'check_failed',
        revision: { id: LIVE_ID + 1, created_at: 1, actor: 'admin', message: '', outcome: 'check_failed', shoes_message: 'bad key', restored_from: null },
        problems: [{ source: 'shoes', line: 2, entry: null, message: 'bad key' }],
        shoes_message: 'bad key',
      },
    } satisfies ApplyResponse)
    await w.find('[data-test="drift-import"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test="drift-banner"]').exists()).toBe(true)
    expect(w.find('.drift-error').text()).toBe("Couldn't resolve it: bad key")
    expect(w.text()).not.toContain('Applied revision')
  })

  it('shows the first problem when the imported file breaks the rules (422)', async () => {
    hub.load.mockImplementation(async () => {
      view.value = { ...liveView(), drift: true }
    })
    const w = await mountView()
    hub.resolveDrift.mockResolvedValue({
      status: 422,
      problems: [{ source: 'rules', line: 1, entry: null, message: 'the editor holds a YAML list' }],
      message: 'Invalid configuration',
    } satisfies ApplyResponse)
    await w.find('[data-test="drift-import"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test="drift-banner"]').exists()).toBe(true)
    expect(w.find('.drift-error').text()).toContain('the editor holds a YAML list')
  })

  it('asks before overwriting the file', async () => {
    hub.load.mockImplementation(async () => {
      view.value = { ...liveView(), drift: true }
    })
    const w = await mountView()
    hub.resolveDrift.mockImplementation(async () => {
      view.value = liveView()
      return applied(LIVE_ID)
    })
    await w.find('[data-test="drift-overwrite"]').trigger('click')
    expect(hub.resolveDrift).not.toHaveBeenCalled()
    await w.find('[data-test="drift-overwrite-do"]').trigger('click')
    await flushPromises()
    expect(hub.resolveDrift).toHaveBeenCalledWith('overwrite')
    expect(w.find('[data-test="drift-banner"]').exists()).toBe(false)
  })

  it('shows the revision list under History', async () => {
    hub.revisions.mockResolvedValue([
      { id: 7, created_at: 1, actor: 'admin', message: 'first', outcome: 'applied', shoes_message: null, restored_from: null },
    ])
    const w = await mountView()
    const row = w.find('[data-test="history-row"]')
    expect(row.text()).toContain('Revision 7')
    expect(row.text()).toContain('first')
  })
})
