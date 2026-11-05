import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import type { ApplyResponse } from '../../../composables/useHubConfig'
import type { ApplyResult, Impact } from '../../../types/hub'

// CodeMirror can't lay out in jsdom: a stub marks where the diff goes.
vi.mock('../DiffView.vue', async () => {
  const { defineComponent, h, onMounted } = await import('vue')
  return {
    default: defineComponent({
      name: 'DiffView',
      props: { base: String, next: String, label: String },
      emits: ['ready'],
      setup(props, { emit }) {
        onMounted(() => emit('ready'))
        return () => h('pre', { class: 'diff-stub' }, `${props.base}=>${props.next}`)
      },
    }),
  }
})

const copy = vi.hoisted(() => ({ copyText: vi.fn() }))
vi.mock('../../../lib/clipboard', () => copy)

import ReviewDialog from '../ReviewDialog.vue'
import { setLocale } from '../../../i18n'

enableAutoUnmount(afterEach)
beforeEach(() => copy.copyText.mockReset().mockResolvedValue(true))

const RouterLinkStub = { props: ['to'], template: '<a class="router-link" :data-to="JSON.stringify(to)"><slot /></a>' }

type Props = InstanceType<typeof ReviewDialog>['$props']
async function mountDialog(props: Partial<Props> = {}) {
  const w = mount(ReviewDialog, {
    props: { open: true, base: 'a: 1\n', next: 'a: 2\n', impact: { kind: 'reload', dropped: [] }, mode: 'apply', ...props },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
  await flushPromises()
  return w
}

const result = (r: Partial<ApplyResult>): ApplyResult => ({ outcome: 'applied', revision: null, problems: [], shoes_message: null, ...r })
const res = (status: ApplyResponse['status'], r?: Partial<ApplyResult>, extra: Partial<ApplyResponse> = {}): ApplyResponse => ({
  status,
  ...(r ? { result: result(r) } : {}),
  ...extra,
})

describe('ReviewDialog', () => {
  it('shows the diff of custom entries, the impact and an optional message', async () => {
    const w = await mountDialog()
    expect(w.find('.diff-stub').text()).toBe('a: 1\n=>a: 2')
    expect(w.text()).toContain('Custom entries')
    expect(w.find('[data-test="impact"]').text()).toBe(
      'Applying reloads shoes. TCP listeners on unchanged addresses keep their connections.',
    )
    await w.find('[data-test="message"]').setValue('  open 2083  ')
    await w.find('[data-test="confirm"]').trigger('click')
    expect(w.emitted('confirm')).toEqual([['open 2083']])
  })

  it('says so when nothing differs, without a diff', async () => {
    const w = await mountDialog({ next: 'a: 1\n' })
    expect(w.find('.diff-stub').exists()).toBe(false)
    expect(w.find('[data-test="diff-none"]').text()).toBe('No differences in the custom entries.')
  })

  it('renders the restart impact and the listeners whose sessions drop', async () => {
    const impact: Impact = { kind: 'restart', dropped: ['main', 'edge'] }
    const w = await mountDialog({ impact })
    const text = w.find('[data-test="impact"]').text()
    expect(text).toContain('This change needs a full restart of shoes; every connection drops.')
    expect(text).toContain('Sessions on these listeners drop: main, edge')
  })

  it('shows no impact in restore mode', async () => {
    const w = await mountDialog({ mode: 'restore', impact: null, revisionId: 3 })
    expect(w.find('[data-test="impact"]').exists()).toBe(false)
    expect(w.find('h2').text()).toBe('Restore revision 3')
    expect(w.find('[data-test="confirm"]').text()).toBe('Restore')
    expect(w.find('[data-test="message"]').exists()).toBe(false)
  })

  it('has no confirm button in diff mode', async () => {
    const w = await mountDialog({ mode: 'diff', revisionId: 4 })
    expect(w.find('h2').text()).toBe('Revision 4 against live')
    expect(w.find('[data-test="confirm"]').exists()).toBe(false)
  })

  it('announces the phases and blocks input while shoes works', async () => {
    const w = await mountDialog({ phase: 'checking' })
    expect(w.find('.live-region').text()).toBe('Checking…')
    expect(w.find('.live-region').attributes('aria-live')).toBe('polite')
    expect(w.find('[data-test="confirm"]').attributes('disabled')).toBeDefined()
    expect(w.find('[data-test="cancel"]').attributes('disabled')).toBeDefined()
    await w.setProps({ phase: 'reloading' })
    expect(w.find('.live-region').text()).toBe('Reloading shoes…')
    expect(w.find('[data-test="confirm"]').text()).toBe('Reloading shoes…')
  })

  it('shows the applied outcome', async () => {
    const w = await mountDialog({ phase: 'done', outcome: res(200, { revision: { id: 8 } as ApplyResult['revision'] }) })
    expect(w.find('[data-test="outcome-applied"]').text()).toBe('Applied revision 8. shoes confirmed it.')
  })

  it('shows unconfirmed with a link to Logs', async () => {
    const w = await mountDialog({ phase: 'done', outcome: res(202, { outcome: 'unconfirmed' }) })
    expect(w.find('[data-test="outcome-unconfirmed"]').text()).toBe(
      "shoes didn't confirm within 30 s. It may be running the new config. Check Logs.",
    )
    expect(JSON.parse(w.find('[data-test="open-logs"]').attributes('data-to')!)).toEqual({ name: 'logs' })
  })

  it('shows what shoes said when it refused the reload', async () => {
    const w = await mountDialog({ phase: 'done', outcome: res(409, { outcome: 'rejected', shoes_message: 'port 2083 in use.' }) })
    expect(w.find('[data-test="outcome-rejected"]').text()).toBe(
      'shoes refused the reload: port 2083 in use. The previous config is running again.',
    )
  })

  it('tidies shoes\' message: ends it with a full stop, trims it, and never leaves it empty', async () => {
    const text = async (m: string | null) =>
      (await mountDialog({ phase: 'done', outcome: res(409, { outcome: 'rejected', shoes_message: m }) })).find('[data-test="outcome-rejected"]').text()
    expect(await text('  bad listener ')).toBe('shoes refused the reload: bad listener. The previous config is running again.')
    expect(await text('bad listener?')).toBe('shoes refused the reload: bad listener? The previous config is running again.')
    expect(await text(null)).toBe('shoes refused the reload: no details. The previous config is running again.')
  })

  it('shows what shoes said when it failed to activate and was restored', async () => {
    const w = await mountDialog({ phase: 'done', outcome: res(409, { outcome: 'failed_restored', shoes_message: 'bind failed.' }) })
    expect(w.find('[data-test="outcome-failedRestored"]').text()).toBe(
      'shoes failed to activate the config and stopped: bind failed. The previous config was restored.',
    )
  })

  it('lists the problems of a failed check and closes back onto the editor', async () => {
    const w = await mountDialog({
      phase: 'done',
      outcome: res(409, { outcome: 'check_failed', problems: [{ source: 'shoes', line: 4, entry: 0, message: "duplicate name 'main'" }] }),
    })
    expect(w.find('[data-test="outcome-checkFailed"]').text()).toBe('shoes check found problems. Nothing was applied.')
    expect(w.find('[data-test="outcome-problems"]').text()).toBe("Line 4: duplicate name 'main'")
    await w.find('[data-test="close"]').trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('shows the stale copy with Load it and Copy my text', async () => {
    const w = await mountDialog({ phase: 'done', outcome: res(412, undefined, { live: 9 }) })
    expect(w.find('[data-test="outcome-stale"]').text()).toBe('Someone applied revision 9 while you were editing.')
    await w.find('[data-test="load-live"]').trigger('click')
    expect(w.emitted('load-live')).toHaveLength(1)
    await w.find('[data-test="copy-mine"]').trigger('click')
    await flushPromises()
    expect(copy.copyText).toHaveBeenCalledWith('a: 2\n')
    expect(w.find('[data-test="copy-state"]').text()).toBe('Copied. Your text is on the clipboard.')
  })

  it('falls back to the hub message when no revision is live', async () => {
    const message = 'Someone changed the configuration while you were editing'
    const w = await mountDialog({ phase: 'done', outcome: res(412, undefined, { live: null, message }) })
    expect(w.find('[data-test="outcome-stale"]').text()).toBe(message)
  })

  it('says when copying failed', async () => {
    copy.copyText.mockResolvedValue(false)
    const w = await mountDialog({ phase: 'done', outcome: res(412, undefined, { live: 9 }) })
    await w.find('[data-test="copy-mine"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test="copy-state"]').text()).toContain("Couldn't copy")
  })

  it('offers no Copy my text when restoring', async () => {
    const w = await mountDialog({ mode: 'restore', phase: 'done', outcome: res(412, undefined, { live: 9 }) })
    expect(w.find('[data-test="load-live"]').exists()).toBe(true)
    expect(w.find('[data-test="copy-mine"]').exists()).toBe(false)
  })

  it('shows a request error and keeps the buttons usable', async () => {
    const w = await mountDialog({ error: 'HTTP 502' })
    expect(w.find('[data-test="request-error"]').text()).toBe('The request failed: HTTP 502')
    expect(w.find('[data-test="confirm"]').attributes('disabled')).toBeUndefined()
  })

  it('renders nothing while closed', async () => {
    const w = await mountDialog({ open: false })
    expect(w.find('h2').exists()).toBe(false)
  })

  it('does not close on Escape while a request runs', async () => {
    const w = await mountDialog({ phase: 'reloading' })
    await w.find('dialog').trigger('cancel')
    expect(w.emitted('close')).toBeUndefined()
    await w.setProps({ phase: 'idle' })
    await w.find('dialog').trigger('cancel')
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('translates an interrupted check at render time and follows a locale switch', async () => {
    const w = await mountDialog({ error: 'interrupted', errorKind: 'interrupted' })
    expect(w.find('[data-test="request-error"]').text()).toBe('The check was interrupted. Try again.')
    await setLocale('ru')
    await flushPromises()
    const ru = w.find('[data-test="request-error"]').text()
    expect(ru).toBe('Проверка была прервана. Повторите попытку.')
    expect(ru).not.toContain('Запрос не удался')
  })

  it('does not treat a server error with the same text as an interruption', async () => {
    const w = await mountDialog({ error: 'The check was interrupted. Try again.' })
    expect(w.find('[data-test="request-error"]').text()).toBe('The request failed: The check was interrupted. Try again.')
  })
})
