import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shallowRef } from 'vue'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { CheckResult, ConfigView as HubConfigView } from '../../types/hub'
import { clearDraft, loadDraft, saveDraft } from '../../lib/config-draft'

const LIVE_ID = 7
const LIVE_TEXT = '- address: 0.0.0.0:8388\n  protocol:\n    type: shadowsocks\n    name: main\n'
const MAIN_YAML = '- address: 127.0.0.1:9090\n  type: controller\n  secret: ••••••\n'

const hub = vi.hoisted(() => ({ load: vi.fn(), check: vi.fn(), schema: vi.fn() }))
const view = shallowRef<HubConfigView | null>(null)
const loading = shallowRef(false)
const error = shallowRef<string | null>(null)
vi.mock('../../composables/useHubConfig', () => ({
  useHubConfig: () => ({ view, etag: shallowRef('"7"'), loading, error, load: hub.load, check: hub.check, schema: hub.schema }),
}))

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
    rendered_yaml: MAIN_YAML + LIVE_TEXT,
    main_yaml: MAIN_YAML,
    drift: false,
    schema_version: '0.3.6',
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

async function mountView() {
  const w = mount(ConfigView)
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
  hub.check.mockReset().mockResolvedValue({ ok: true, problems: [], impact: { kind: 'reload', dropped: [] } } satisfies CheckResult)
  hub.schema.mockReset().mockResolvedValue({ type: 'array' })
  clearDraft(LIVE_ID)
  stubWidth(1280)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  clearDraft(LIVE_ID)
})

describe('ConfigView', () => {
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
    hub.check.mockResolvedValue({ ok: false, problems: [{ source: 'shoes', line: 4, entry: 0, message: "duplicate name 'main'" }], impact: null })
    const w = await mountView()
    await w.find('.editor-stub').setValue(`${LIVE_TEXT}#x`)
    vi.advanceTimersByTime(800)
    await flushPromises()
    expect(w.find('[role="tab"][aria-selected="true"]').text()).toContain('Problems')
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
    answer({ ok: false, problems: [{ source: 'shoes', line: 1, entry: 0, message: 'late' }], impact: null })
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

  it('shows main.yaml read-only with the secret redacted', async () => {
    const w = await mountView()
    const tab = w.findAll('[role="tab"]').find((t) => t.text() === 'main.yaml')!
    await tab.trigger('click')
    expect(tab.attributes('aria-selected')).toBe('true')
    const panel = w.find(`#${tab.attributes('aria-controls')}`)
    const pre = panel.find('pre').text()
    expect(pre).toContain('type: controller')
    expect(pre).toContain('secret: Secret hidden')
    expect(panel.find('textarea').exists()).toBe(false)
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
