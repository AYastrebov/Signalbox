import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shallowRef, type ShallowRef } from 'vue'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'
import type { LogEntry, LogLevel } from '../../types/api'

// One fake channel per level, like useStream's `logs:<level>` keys.
type Channel = { state: ShallowRef<LogEntry[]>; status: ShallowRef<string>; error: ShallowRef<string | null> }
const channels = new Map<string, Channel>()
const subscribed: string[] = []
function channel(level: string): Channel {
  let c = channels.get(level)
  if (!c) {
    c = { state: shallowRef([]), status: shallowRef('open'), error: shallowRef(null) }
    channels.set(level, c)
  }
  return c
}
vi.mock('../../composables/streams', () => ({
  LOG_HISTORY: 1000,
  useLogs: (level: string) => {
    subscribed.push(level)
    return { ...channel(level), connected: shallowRef(true) }
  },
}))
const api = vi.hoisted(() => ({ fetchConfigs: vi.fn(async () => ({ mode: 'rule', 'mode-list': ['rule'], 'log-level': 'info' as LogLevel })) }))
vi.mock('../../composables/useApi', () => ({ useApi: () => api }))

const mode = vi.hoisted(() => ({ value: 'direct' }))
vi.mock('../../lib/app-mode', () => ({ getAppMode: () => mode.value }))
const hubFetch = vi.hoisted(() => vi.fn())
vi.mock('../../lib/hub-api', () => ({ hubFetch, fetchHubStatus: vi.fn() }))

import LogsView from '../LogsView.vue'
import { useSessionStore } from '../../stores/session'

enableAutoUnmount(afterEach)

let seq = 0
function line(level: string, message: string, l: LogEntry['level'] = 'info') {
  const c = channel(level)
  c.state.value = [...c.state.value, { seq: ++seq, level: l, time: '2026-11-04T09:19:22.944Z', message }]
}

let router: Router
async function setup(path = '/logs') {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/logs', name: 'logs', component: LogsView },
      { path: '/connections', name: 'connections', component: { render: () => null } },
    ],
  })
  await router.push(path)
  const w = mount(LogsView, { global: { plugins: [router] }, attachTo: document.body })
  await flushPromises()
  return w
}

const messages = (w: Awaited<ReturnType<typeof setup>>) => w.findAll('.row .message').map((m) => m.text())

beforeEach(() => {
  setActivePinia(createPinia())
  channels.clear()
  subscribed.length = 0
  api.fetchConfigs.mockClear()
  hubFetch.mockReset()
  mode.value = 'direct'
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('LogsView', () => {
  it('tails info by default and links addresses into Connections', async () => {
    const w = await setup()
    expect(subscribed).toEqual(['info'])
    line('info', '127.0.0.1:53874 -> github.com:443 via proxy')
    await flushPromises()
    expect(messages(w)).toEqual(['127.0.0.1:53874 -> github.com:443 via proxy'])
    const hrefs = w.findAll('.row a.addr').map((a) => a.attributes('href'))
    expect(hrefs).toEqual(['/connections?q=127.0.0.1', '/connections?q=github.com'])
  })

  it('tags a client hanging up, and hides those lines on request', async () => {
    const w = await setup()
    const close = '203.0.113.7:36734 finished with error: Os { code: 104, kind: ConnectionReset, message: "Connection reset by peer" }'
    line('info', close, 'error')
    line('info', 'dial failed: no route', 'error')
    await flushPromises()
    const rows = w.findAll('.row')
    expect(rows[0].classes()).toContain('client-close')
    expect(rows[0].find('.tag').text()).toBe('Client closed')
    expect(rows[1].find('.tag').exists()).toBe(false)
    const hide = w.findAll('button').find((b) => b.text() === 'Hide client closes')!
    await hide.trigger('click')
    expect(hide.attributes('aria-pressed')).toBe('true')
    expect(messages(w)).toEqual(['dial failed: no route'])
  })

  it('says so when every line is a hidden client close', async () => {
    const w = await setup()
    line('info', '203.0.113.7:1 finished with error: Kind(BrokenPipe)', 'error')
    await flushPromises()
    await w.findAll('button').find((b) => b.text() === 'Hide client closes')!.trigger('click')
    expect(w.find('.empty').text()).toContain('Every line here is a client hanging up')
  })

  it('switching level opens that level’s stream with a fresh buffer', async () => {
    const w = await setup()
    line('info', 'old info line')
    await flushPromises()
    await w.findAll('.level-btn').find((b) => b.text() === 'error')!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ level: 'error' })
    expect(subscribed).toEqual(['info', 'error'])
    expect(messages(w)).toEqual([])
    line('error', 'boom', 'error')
    await flushPromises()
    expect(messages(w)).toEqual(['boom'])
  })

  it('searches within the selected level, kept in the URL', async () => {
    const w = await setup('/logs?level=warning')
    line('warning', 'auto: home-wg probe timed out', 'warning')
    line('warning', 'selector persisted', 'warning')
    await flushPromises()
    await w.find('.search input').setValue('PROBE')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ level: 'warning', q: 'PROBE' })
    expect(messages(w)).toEqual(['auto: home-wg probe timed out'])
    await w.find('.search input').setValue('nothing like it')
    await flushPromises()
    expect(w.find('.empty').text()).toContain('No lines in the buffer match')
  })

  it('explains a quiet stream with the RUST_LOG hint instead of waiting forever', async () => {
    vi.useFakeTimers()
    api.fetchConfigs.mockResolvedValueOnce({ mode: 'rule', 'mode-list': ['rule'], 'log-level': 'error' })
    const w = await setup('/logs?level=error')
    expect(w.find('.empty').text()).toContain('Listening for error lines')
    await vi.advanceTimersByTimeAsync(31_000)
    const text = w.find('.empty').text()
    expect(text).toContain('No log lines in the last 30 s')
    expect(text).toContain('its default log level is error')
    expect(text).toContain('RUST_LOG=info')
  })

  it('notes when the selected level is below shoes’ default log level', async () => {
    api.fetchConfigs.mockResolvedValueOnce({ mode: 'rule', 'mode-list': ['rule'], 'log-level': 'error' })
    const w = await setup()
    const note = w.find('.note').text()
    // A default, not a ceiling: RUST_LOG=shoes=info would still let them through.
    expect(note).toContain("shoes' default log level is error, so info lines only arrive from targets RUST_LOG raises")
    expect(note).toContain('RUST_LOG=info')
  })

  it('spells warning as RUST_LOG parses it', async () => {
    api.fetchConfigs.mockResolvedValueOnce({ mode: 'rule', 'mode-list': ['rule'], 'log-level': 'error' })
    const w = await setup('/logs?level=warning')
    const note = w.find('.note').text()
    expect(note).toContain('RUST_LOG=warn.')
    expect(note).toContain('shoes=warn')
    expect(note).not.toContain('RUST_LOG=warning')
  })

  it('reads a silent default (target-only RUST_LOG) as off, not as "nothing arrives"', async () => {
    api.fetchConfigs.mockResolvedValueOnce({ mode: 'rule', 'mode-list': ['rule'], 'log-level': 'silent' })
    const w = await setup()
    line('info', 'still arrives from shoes=info')
    await flushPromises()
    expect(w.find('.note').text()).toContain("default log level is off, so info lines only arrive from targets")
    expect(messages(w)).toEqual(['still arrives from shoes=info'])
  })

  it('pause holds the view and counts new lines; clear empties the local buffer', async () => {
    const w = await setup()
    line('info', 'one')
    await flushPromises()
    const pause = w.findAll('.toolbar .ui-btn').find((b) => b.text() === 'Pause')!
    await pause.trigger('click')
    line('info', 'two')
    line('info', 'three')
    await flushPromises()
    expect(messages(w)).toEqual(['one'])
    const resume = w.findAll('.toolbar .ui-btn').find((b) => b.text().startsWith('Resume'))!
    expect(resume.text()).toBe('Resume (2)')
    await resume.trigger('click')
    await flushPromises()
    expect(messages(w)).toEqual(['one', 'two', 'three'])

    await w.findAll('.toolbar .ui-btn').find((b) => b.text() === 'Clear')!.trigger('click')
    await flushPromises()
    expect(messages(w)).toEqual([])
    expect(w.find('.empty').text()).toContain('Cleared')
    line('info', 'four')
    await flushPromises()
    expect(messages(w)).toEqual(['four'])
  })

  it('offers every level in direct mode, and says which a released shoes lacks', async () => {
    api.fetchConfigs.mockResolvedValueOnce({ mode: 'rule', 'mode-list': ['rule'], 'log-level': 'trace' })
    const w = await setup('/logs?level=debug')
    expect(w.findAll('.level-btn').map((b) => b.text())).toEqual(['error', 'warning', 'info', 'debug', 'trace'])
    expect(w.find('.note').text()).toContain('Released builds of shoes have no debug messages')
    expect(hubFetch).not.toHaveBeenCalled()
  })

  describe('with a hub that can change the level', () => {
    const answer = (setting: object, status = 200) => new Response(JSON.stringify(setting), { status })
    beforeEach(() => {
      mode.value = 'hub'
      useSessionStore().features = ['log-level']
      hubFetch.mockImplementation(async () => answer({ level: 'error', from: 'default', pending: null }))
    })
    const button = (w: Awaited<ReturnType<typeof setup>>) => w.get('[data-test="log-level-change"]')

    it('says what shoes writes, and changes it there and back', async () => {
      const w = await setup()
      expect(w.get('[data-test="log-level"]').text()).toContain('shoes writes errors only.')
      expect(w.text()).not.toContain('RUST_LOG')
      expect(api.fetchConfigs).not.toHaveBeenCalled()

      hubFetch.mockImplementation(async () => answer({ level: 'info', from: 'panel', pending: null }))
      expect(button(w).text()).toBe('Write info too')
      await button(w).trigger('click')
      await flushPromises()
      const [path, init] = hubFetch.mock.lastCall!
      expect([path, init.method, JSON.parse(init.body)]).toEqual(['/settings/log-level', 'PUT', { level: 'info' }])
      expect(w.get('[data-test="log-level"]').text()).toContain('shoes writes info and above.')
      expect(button(w).text()).toBe('Errors only')
      await button(w).trigger('click')
      expect(JSON.parse(hubFetch.mock.lastCall![1].body)).toEqual({ level: 'error' })
    })

    it('has no levels a released shoes lacks, in the address either', async () => {
      const w = await setup('/logs?level=trace')
      expect(w.findAll('.level-btn').map((b) => b.text())).toEqual(['error', 'warning', 'info'])
      expect(subscribed).toEqual(['info'])
    })

    it('says when the change waits for the next start, and takes it back', async () => {
      hubFetch.mockImplementation(async () => answer({ level: 'error', from: 'panel', pending: 'info' }))
      const w = await setup()
      expect(w.get('[data-test="log-level"]').text()).toContain('shoes writes errors only. It adds info when it next starts.')
      expect(button(w).text()).toBe('Errors only')
    })

    it('keeps what it said when a change fails, with the reason', async () => {
      const w = await setup()
      hubFetch.mockImplementation(async () => answer({ message: 'database is locked' }, 500))
      await button(w).trigger('click')
      await flushPromises()
      expect(w.get('[data-test="log-level-error"]').text()).toContain('database is locked')
      expect(w.get('[data-test="log-level"]').text()).toContain('shoes writes errors only.')
    })

    it('asks again once shoes is back', async () => {
      const w = await setup()
      const status = channel('info').status
      status.value = 'reconnecting'
      await flushPromises()
      hubFetch.mockImplementation(async () => answer({ level: 'info', from: 'panel', pending: null }))
      status.value = 'open'
      await flushPromises()
      expect(w.get('[data-test="log-level"]').text()).toContain('shoes writes info and above.')
    })

    it('explains RUST_LOG as before with a hub that cannot', async () => {
      useSessionStore().features = []
      api.fetchConfigs.mockResolvedValueOnce({ mode: 'rule', 'mode-list': ['rule'], 'log-level': 'error' })
      const w = await setup()
      expect(w.find('[data-test="log-level"]').exists()).toBe(false)
      expect(w.find('.note').text()).toContain("in shoes-admin's environment")
      expect(hubFetch).not.toHaveBeenCalled()
    })
  })

  describe('with a hub that keeps the last lines', () => {
    const at = (time: string) => Date.parse(`2026-11-04T09:19:${time}Z`)
    const started = { at: at('00.000'), kind: 'started', level: null, message: '' }
    const old = (time: string, message: string, level: string | null = 'info') => ({ at: at(time), kind: 'line', level, message })
    let lines: object[]
    beforeEach(() => {
      mode.value = 'hub'
      useSessionStore().features = ['recent-logs']
      lines = [started, old('00.100', 'Servers ready', null), old('10.000', 'before'), old('11.000', 'it broke', 'error')]
      hubFetch.mockImplementation(async () => new Response(JSON.stringify({ lines })))
    })
    const clear = (w: Awaited<ReturnType<typeof setup>>) => w.findAll('.toolbar .ui-btn').find((b) => b.text() === 'Clear')!.trigger('click')

    it('opens with them, and where shoes started, before the live ones', async () => {
      const w = await setup()
      expect(hubFetch.mock.lastCall![0]).toBe('/logs/recent')
      expect(w.get('[data-test="log-started"]').text()).toContain('shoes started')
      line('info', 'now')
      await flushPromises()
      expect(messages(w)).toEqual(['Servers ready', 'before', 'it broke', 'now'])
    })

    it('shows a line once that both have, though shoes prints it in ASCII', async () => {
      lines.push(old('22.945', 'caf? opened'), old('22.950', 'and on'))
      const w = await setup()
      line('info', 'café opened')
      line('info', 'and on')
      await flushPromises()
      expect(messages(w)).toEqual(['Servers ready', 'before', 'it broke', 'café opened', 'and on'])
    })

    it('filters them by level, but for what shoes wrote without one', async () => {
      const w = await setup('/logs?level=error')
      expect(messages(w)).toEqual(['Servers ready', 'it broke'])
      await w.find('.search input').setValue('broke')
      await flushPromises()
      expect(messages(w)).toEqual(['it broke'])
      expect(w.find('[data-test="log-started"]').exists()).toBe(false)
    })

    it('clears them, and keeps them away when the stream opens again', async () => {
      const w = await setup()
      await clear(w)
      expect(w.find('.empty').text()).toContain('Cleared')
      const c = channel('info')
      c.status.value = 'reconnecting'
      await flushPromises()
      lines.push(old('30.000', 'shoes: no', null))
      c.status.value = 'open'
      await flushPromises()
      expect(messages(w)).toEqual(['shoes: no'])
    })

    it('goes on from them while the stream is away, then from where it opens', async () => {
      vi.useFakeTimers()
      const w = await setup()
      const c = channel('info')
      line('info', 'now')
      await flushPromises()
      c.status.value = 'reconnecting'
      lines.push(old('22.944', 'now'), old('40.000', 'last words', null))
      await vi.advanceTimersByTimeAsync(0)
      expect(messages(w).slice(-2)).toEqual(['now', 'last words'])
      lines.push({ ...started, at: at('41.000') })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(w.findAll('[data-test="log-started"]')).toHaveLength(2)
      // It opens with nothing of its own.
      c.state.value = []
      c.status.value = 'open'
      await vi.advanceTimersByTimeAsync(0)
      expect(messages(w).slice(-2)).toEqual(['now', 'last words'])
      const asked = hubFetch.mock.calls.length
      await vi.advanceTimersByTimeAsync(20_000)
      expect(hubFetch.mock.calls.length).toBe(asked)
    })

    it('tails as ever when the hub has no answer, or is too old to ask', async () => {
      hubFetch.mockImplementation(async () => new Response('{}', { status: 500 }))
      let w = await setup()
      line('info', 'one')
      await flushPromises()
      expect(messages(w)).toEqual(['one'])
      w.unmount()
      hubFetch.mockClear()
      useSessionStore().features = []
      w = await setup()
      expect(messages(w)).toEqual(['one'])
      expect(hubFetch).not.toHaveBeenCalled()
    })
  })
})
