import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import type { ApplyResponse } from '../../../composables/useHubConfig'
import type { ApplyResult, Certificate, Impact } from '../../../types/hub'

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
import { showChanges } from './show-changes'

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

describe('ReviewDialog on an entries page (spec 35)', () => {
  const impact = { kind: 'restart' as const, dropped: ['edge'] }

  it('leads with what changes and what applying does, with the diff and the message behind Show changes', async () => {
    const w = await mountDialog({ file: 'panel', title: 'Add edge', impact, summary: { added: { what: 'VLESS · Reality · Vision', where: '0.0.0.0:443' } } })
    await vi.dynamicImportSettled()
    await flushPromises()
    expect(w.get('[data-test="summary"]').text()).toBe('VLESS · Reality · Vision, listening on 0.0.0.0:443.')
    const fold = w.get('[data-test="changes"]')
    expect(fold.element.tagName).toBe('DETAILS')
    expect((fold.element as HTMLDetailsElement).open).toBe(false)
    expect(fold.get('summary').text()).toBe('Show changes')
    // No YAML, and no editor loaded for it, until it's asked for.
    expect(w.find('.diff-stub').exists()).toBe(false)
    // The impact is said before the fold, not inside it.
    const impactEl = w.get('[data-test="impact"]').element
    expect(fold.element.contains(impactEl)).toBe(false)
    expect(impactEl.compareDocumentPosition(fold.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(impactEl.textContent).toContain('edge')
    expect(fold.element.contains(w.get('[data-test="message"]').element)).toBe(true)

    await showChanges(w)
    expect(w.get('.diff-stub').text()).toBe('a: 1\n=>a: 2')
    expect(w.get('[data-test="diff-title"]').text()).toBe('Changes to panel.shoes.yaml')
    await w.get('[data-test="message"]').setValue('open 443')
    await w.get('[data-test="confirm"]').trigger('click')
    expect(w.emitted('confirm')).toEqual([['open 443']])
  })

  it('warns of a certificate outside its dates, though shoes takes it', async () => {
    const c = { kind: 'files', state: 'expired', entry: null, path: '/etc/a.pem', names: ['proxy.example.com'], not_before: 1_796_083_200, not_after: 1_797_000_000, listeners: [] } as unknown as Certificate
    const w = await mountDialog({ file: 'panel', impact, certificates: [c, { ...c, state: 'not_yet', names: [] }] })
    const texts = w.findAll('[data-test="review-certificates"] p').map((p) => p.text())
    expect(texts[0]).toMatch(/^The certificate for proxy\.example\.com expired on .*2026\. Devices can't connect/)
    expect(texts[1]).toMatch(/^The certificate for \/etc\/a\.pem isn't valid until .*2026\./)
    expect(w.get('[data-test="confirm"]').attributes('disabled')).toBeUndefined()
  })

  it('applies without the fold ever opened, and folds again the next time it opens', async () => {
    const w = await mountDialog({ file: 'panel' })
    await w.get('[data-test="confirm"]').trigger('click')
    expect(w.emitted('confirm')).toEqual([['']])
    await showChanges(w)
    await w.setProps({ open: false })
    await w.setProps({ open: true })
    await flushPromises()
    expect((w.get('[data-test="changes"]').element as HTMLDetailsElement).open).toBe(false)
  })

  it('names the settings that differ as the form labels them, five at most, and never their values', async () => {
    const changed = [['name'], ['protocol', 'reality_targets', 'www.example.org'], ['protocol', 'reality_targets', 'www.google.com'], ['protocol', 'reality_targets', 'x', 'private_key']]
    const w = await mountDialog({ file: 'panel', next: 'private_key: hunter2\n', summary: { changed } })
    expect(w.get('[data-test="summary"]').text()).toBe('Changes: Name, Reality targets, Private key.')
    expect(w.text()).not.toContain('hunter2')

    const many = ['name', 'address', 'transport', 'sniff', 'dns', 'rules', 'tcp_settings', 'made_up_key'].map((k) => [k])
    await w.setProps({ summary: { changed: many } })
    expect(w.get('[data-test="summary"]').text()).toBe('Changes: Name, Listen address, Transport, Sniff hostnames, DNS and 3 more settings.')
    await w.setProps({ summary: { changed: many.slice(0, 6) } })
    expect(w.get('[data-test="summary"]').text()).toMatch(/and 1 more setting\.$/)
    // A key no form has is shown as written.
    await w.setProps({ summary: { changed: [['made_up_key']] } })
    expect(w.get('[data-test="summary"]').text()).toBe('Changes: made_up_key.')
  })

  it('says nothing of its own for a change the title names, or one with no difference', async () => {
    const w = await mountDialog({ file: 'panel', title: 'Delete edge' })
    expect(w.find('[data-test="summary"]').exists()).toBe(false)
    await w.setProps({ summary: { changed: [] } })
    expect(w.find('[data-test="summary"]').exists()).toBe(false)
  })

  it('keeps the diff in view for the custom text, a restore and a comparison', async () => {
    for (const props of [{}, { mode: 'restore' as const, revisionId: 3 }, { mode: 'diff' as const, revisionId: 3 }, { file: 'panel' as const, mode: 'diff' as const }]) {
      const w = await mountDialog(props)
      await vi.dynamicImportSettled()
      await flushPromises()
      expect(w.find('details[data-test="changes"]').exists()).toBe(false)
      expect(w.find('.diff-stub').exists()).toBe(true)
      w.unmount()
    }
  })
})

describe('ReviewDialog', () => {
  it('shows the diff of custom entries, the impact and an optional message', async () => {
    const w = await mountDialog()
    expect(w.find('.diff-stub').text()).toBe('a: 1\n=>a: 2')
    expect(w.text()).toContain('Custom entries')
    expect(w.find('[data-test="impact"]').text()).toBe(
      'Applying reloads shoes. TCP and WireGuard listeners on unchanged addresses keep their connections.',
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

  it('says when shoes downloads a rule set on apply (spec 28 B11)', async () => {
    const w = await mountDialog({ impact: { kind: 'reload', dropped: [], downloads: true } })
    expect(w.find('[data-test="impact-downloads"]').text()).toContain('It was checked without that list')
    const plain = await mountDialog({ impact: { kind: 'reload', dropped: [], downloads: false } })
    expect(plain.find('[data-test="impact-downloads"]').exists()).toBe(false)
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

// Review Focus 1: the entries pages' diff of panel.shoes.yaml hides every secret on both sides
// until the operator shows them.
describe('ReviewDialog on panel.shoes.yaml', () => {
  const PEM = ['-----BEGIN PRIVATE KEY-----', 'MIIEpemSECRET', '-----END PRIVATE KEY-----']
  const panel = (pw: string) =>
    [
      '# managed: 1',
      '- name: ss',
      '  address: 0.0.0.0:8388',
      '  protocol:',
      '    type: shadowsocks',
      `    password: ${pw}`,
      '# managed: 2',
      '- name: wg',
      '  address: 0.0.0.0:51820',
      '  protocol:',
      '    type: wireguard',
      '    private_key: WGprivSECRET=',
      '# managed: 3',
      '- pem: site',
      '  data: |',
      ...PEM.map((l) => `    ${l}`),
      '',
    ].join('\n')
  const SECRETS = ['pwOLD', 'pwNEW', 'WGprivSECRET=', 'MIIEpemSECRET', 'BEGIN PRIVATE KEY']

  async function mountPanel(props: Partial<Props> = {}) {
    const w = await mountDialog({ file: 'panel', base: panel('pwOLD'), next: panel('pwNEW'), ...props })
    // An entries page's review keeps the diff behind Show changes.
    await showChanges(w)
    return w
  }
  const dialogText = (w: Awaited<ReturnType<typeof mountPanel>>) => w.element.textContent ?? ''

  it('never shows a PEM data, a password or a WireGuard private key until Show', async () => {
    const w = await mountPanel()
    expect(w.find('.diff-stub').exists()).toBe(true)
    for (const s of SECRETS) expect(dialogText(w), s).not.toContain(s)
    const show = w.find('[data-test="show-secrets"]')
    expect(show.text()).toBe('Show secrets')
    expect(show.attributes('aria-pressed')).toBe('false')
    await show.trigger('click')
    expect(show.attributes('aria-pressed')).toBe('true')
    for (const s of SECRETS) expect(dialogText(w), s).toContain(s)
  })

  it('keeps a changed secret changed and an unchanged one the same', async () => {
    const w = await mountPanel()
    const [base, next] = w.find('.diff-stub').text().split('=>')
    const line = (t: string, key: string) => t.split('\n').find((l) => l.includes(`${key}:`))
    expect(line(base, 'password')).not.toBe(line(next, 'password'))
    expect(line(next, 'password')).toMatch(/password: \[hidden \d+\]/)
    expect(line(base, 'private_key')).toBe(line(next, 'private_key'))
    expect(line(base, 'data')).toBe(line(next, 'data'))
  })

  it('hides them again each time it opens', async () => {
    const w = await mountPanel()
    await w.find('[data-test="show-secrets"]').trigger('click')
    await w.setProps({ open: false })
    await w.setProps({ open: true })
    await flushPromises()
    expect(w.find('[data-test="show-secrets"]').attributes('aria-pressed')).toBe('false')
    for (const s of SECRETS) expect(dialogText(w), s).not.toContain(s)
  })

  it('names the file it shows', async () => {
    const w = await mountPanel()
    expect(w.find('[data-test="diff-title"]').text()).toBe('Changes to panel.shoes.yaml')
    expect(w.text()).not.toContain('Custom entries')
    const same = await mountPanel({ next: panel('pwOLD') })
    expect(same.find('[data-test="diff-none"]').text()).toBe('No changes to panel.shoes.yaml.')
  })

  it('offers no Show without secrets, and the Config page’s diff stays as typed', async () => {
    const plain = await mountPanel({ base: '- name: a\n', next: '- name: b\n' })
    expect(plain.find('[data-test="show-secrets"]').exists()).toBe(false)
    const custom = await mountDialog({ base: 'password: typed1\n', next: 'password: typed2\n' })
    expect(custom.find('[data-test="diff-title"]').text()).toBe('Custom entries')
    expect(custom.find('.diff-stub').text()).toContain('typed2')
    expect(custom.find('[data-test="show-secrets"]').exists()).toBe(false)
  })
})

describe('ReviewDialog: a change to an entry in use', () => {
  const ACK = 'I understand 2 entries use strict.'
  const mountInUse = (props: Partial<Props> = {}) =>
    mount(ReviewDialog, {
      props: { open: true, base: 'a: 1\n', next: 'a: 2\n', impact: null, mode: 'apply', acknowledge: ACK, ...props },
      slots: { notes: '<div data-test="used-by">used by edge</div>' },
      global: { stubs: { RouterLink: RouterLinkStub } },
    })

  it('keeps Apply off until the operator ticks that they understand', async () => {
    const w = mountInUse()
    await flushPromises()
    const box = w.get('[data-test="acknowledge"]')
    expect(box.text()).toBe(ACK)
    expect(w.get('[data-test="confirm"]').attributes('disabled')).toBeDefined()
    await box.get('input').setValue(true)
    expect(w.get('[data-test="confirm"]').attributes('disabled')).toBeUndefined()
    await w.get('[data-test="confirm"]').trigger('click')
    expect(w.emitted('confirm')).toHaveLength(1)
    // Unticked again on the next open.
    await w.setProps({ open: false })
    await w.setProps({ open: true })
    await flushPromises()
    expect((w.get('[data-test="acknowledge"] input').element as HTMLInputElement).checked).toBe(false)
    expect(w.get('[data-test="confirm"]').attributes('disabled')).toBeDefined()
  })

  it('has nothing to apply when shoes refuses the change', async () => {
    const w = mountInUse({ refusal: ['unknown client group strict'] })
    await flushPromises()
    // The warning says why already; without one, shoes' own words do.
    expect(w.find('[data-test="refusal"]').exists()).toBe(false)
    expect(w.find('[data-test="acknowledge"]').exists()).toBe(false)
    expect(w.find('[data-test="confirm"]').exists()).toBe(false)
    expect(w.find('[data-test="message"]').exists()).toBe(false)
    expect(w.get('[data-test="cancel"]').text()).toBe('Close')
    expect(w.find('[data-test="used-by"]').exists()).toBe(true)
    await w.setProps({ acknowledge: null })
    expect(w.get('[data-test="refusal"]').text()).toBe('shoes refuses this change: unknown client group strict')
  })

  it('keeps the checkbox in the pinned footer beside Apply, and the outcome’s Close pinned too', async () => {
    // On a phone the diff and the notes run past the first screen; the footer stays in view.
    const w = mountInUse()
    await flushPromises()
    const footer = w.get('.review-actions--sticky')
    expect(footer.find('[data-test="acknowledge"]').exists()).toBe(true)
    expect(footer.find('[data-test="confirm"]').exists()).toBe(true)
    expect(footer.find('[data-test="cancel"]').exists()).toBe(true)
    // Nothing follows the footer, so it sits on the dialog's bottom edge.
    expect(footer.element.nextElementSibling).toBeNull()
    await w.setProps({ phase: 'done', outcome: res(409, { outcome: 'rejected', shoes_message: 'no' }) })
    const done = w.get('.review-actions--sticky')
    expect(done.find('[data-test="close"]').exists()).toBe(true)
    expect(done.element.nextElementSibling).toBeNull()
  })

  it('asks nothing without one', async () => {
    const w = mountInUse({ acknowledge: null })
    await flushPromises()
    expect(w.find('[data-test="acknowledge"]').exists()).toBe(false)
    expect(w.get('[data-test="confirm"]').attributes('disabled')).toBeUndefined()
  })

  it('keeps the notes beside a refusal, and wraps a long path in shoes’ message', async () => {
    const path = '/tmp/shoes-admin-check-0123456789abcdef/panel.shoes.yaml'
    const w = mountInUse({ phase: 'done', outcome: res(409, { outcome: 'rejected', shoes_message: `unknown rule group strict in ${path}` }) })
    await flushPromises()
    expect(w.get('[data-test="outcome-rejected"]').text()).toContain(path)
    expect(w.find('[data-test="used-by"]').exists()).toBe(true)
    expect(w.find('[data-test="acknowledge"]').exists()).toBe(false)
    // An applied change has nothing left to warn about.
    await w.setProps({ outcome: res(200, { outcome: 'applied' }) })
    expect(w.find('[data-test="used-by"]').exists()).toBe(false)
  })
})
