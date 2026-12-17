import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { EntriesView } from '../../types/hub'

const hub = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../lib/hub-api', () => ({ hubFetch: (p: string, i?: RequestInit) => hub.fetch(p, i) }))

// CodeMirror's diff can't lay out in jsdom.
vi.mock('../../components/config/DiffView.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ props: { base: String, next: String, label: String }, setup: (p) => () => h('pre', { class: 'diff-stub' }, `${p.base}=>${p.next}`) }) }
})

import { mockHubFetch, resetMockHub } from '../../mock/hub'
import { useSessionStore } from '../../stores/session'
import CertificatesView from '../CertificatesView.vue'
import { chooseRowAction, expectRowDraft, expectSaveFocusReturn, expectStaleSave, rowMenu } from './review-focus'
import { showChanges } from '../../components/config/__tests__/show-changes'

enableAutoUnmount(afterEach)

type W = VueWrapper
type Obj = Record<string, unknown>
const $ = (w: W, test: string) => w.find(`[data-test="${test}"]`)
const rowsIn = (w: W, section: string) => w.findAll(`[data-test="${section}"] [data-test="certificate-row"]`)
const rowNamed = (w: W, name: string) => w.findAll('[data-test="certificate-row"]').find((r) => r.find('.certificate-name').text() === name)!
const valueOf = (w: W, sel: string) => (w.get(sel).element as HTMLInputElement | HTMLSelectElement).value

/** RouterLink as a plain link that shows where it goes. */
const RouterLink = {
  props: ['to'],
  template: `<a class="link-stub" :data-to="typeof to === 'string' ? to : to.name"><slot /></a>`,
}

async function hubWrite(path: string, method: string, body: unknown) {
  const live = ((await (await mockHubFetch('/entries')).json()) as EntriesView).live ?? 0
  return mockHubFetch(path, { method, headers: { 'If-Match': `"${live}"`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

async function setCustom(yaml: string) {
  const live = ((await (await mockHubFetch('/entries')).json()) as EntriesView).live ?? 0
  await mockHubFetch('/config', { method: 'PUT', headers: { 'If-Match': `"${live}"` }, body: JSON.stringify({ custom_yaml: yaml }) })
}

async function settle() {
  for (let i = 0; i < 6; i++) await flushPromises()
}

const FEATURES = ['forms-listeners', 'forms-certificates', 'forms-adopt']
const DIRS = { config: '/etc/signalbox', data: '/var/lib/signalbox' }
const LE = 'https://acme-v02.api.letsencrypt.org/directory'
const STAGING = 'https://acme-staging-v02.api.letsencrypt.org/directory'
const TERMS = 'https://letsencrypt.org/documents/LE-SA-v1.5-February-24-2025.pdf'

async function mountView(features = FEATURES) {
  const session = useSessionStore()
  session.features = features
  session.username = 'admin'
  session.dirs = DIRS
  const w = mount(CertificatesView, { attachTo: document.body, global: { stubs: { RouterLink } } })
  await settle()
  // The schema loads with a dynamic import: the Add button waits for it.
  for (let i = 0; i < 50 && w.find('[data-test="add-certificate"]').attributes('disabled') !== undefined; i++) await new Promise((r) => setTimeout(r, 10))
  await settle()
  return w
}

async function confirmReview(w: W) {
  expect(w.find('.review-dialog [data-test="confirm"]').exists()).toBe(true)
  await w.find('.review-dialog [data-test="confirm"]').trigger('click')
  await settle()
}

async function addStart(w: W, start: 'files' | 'acme' | 'pem', name: string) {
  await $(w, 'add-certificate').trigger('click')
  await settle()
  await $(w, `start-${start}`).setValue(true)
  await $(w, 'add-name').setValue(name)
  await w.find('.add-certificate').trigger('submit')
  await settle()
}

const posted = () => hub.fetch.mock.calls.filter(([p, i]) => p === '/entries' && i?.method === 'POST').map(([, i]) => JSON.parse(i.body).entry as Obj)
const generated = () => hub.fetch.mock.calls.filter(([p]) => p === '/generate/acme-terms').map(([, i]) => JSON.parse(i.body) as Obj)
const history = async () => JSON.stringify(await (await mockHubFetch('/config/revisions')).json())

const edge: Obj = { certificate_source: 'edge', type: 'files', cert: '/etc/signalbox/edge.crt', key: '/etc/signalbox/edge.key' }
const ca: Obj = { pem: 'ca', path: 'certs/ca.pem' }
const tlsIn: Obj = {
  name: 'tls-in',
  address: '0.0.0.0:443',
  protocol: { type: 'tls', tls_targets: { 'vpn.example.com': { certificate_source: 'edge', client_ca_certs: ['ca'], protocol: { type: 'trojan', password: 'p' } } } },
}
const hy: Obj = {
  name: 'hy',
  address: '0.0.0.0:8443',
  transport: 'quic',
  quic_settings: { certificate_source: 'le', alpn_protocols: ['h3'] },
  protocol: { type: 'hysteria2', password: 'p' },
}
const SECRET = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7'

beforeEach(async () => {
  setActivePinia(createPinia())
  resetMockHub()
  localStorage.clear()
  hub.fetch.mockReset()
  hub.fetch.mockImplementation((p: string, i?: RequestInit) => mockHubFetch(p, i))
  await mockHubFetch('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin' }) })
})

afterEach(() => {
  localStorage.clear()
})

describe('CertificatesView', () => {
  it('lists sources and PEMs from every source with their users', async () => {
    await hubWrite('/entries', 'POST', { entry: edge })
    await hubWrite('/entries', 'POST', { entry: ca })
    await hubWrite('/entries', 'POST', { entry: tlsIn })
    await hubWrite('/entries', 'POST', { entry: hy })
    await setCustom(
      [
        '- certificate_source: le',
        '  type: acme',
        '  domains: [vpn.example.com, www.example.com]',
        `  directory_url: ${LE}`,
        '  state_dir: /var/lib/signalbox/acme/le',
        '  challenge:',
        '    type: http01',
        "    listen: ['0.0.0.0:80']",
        '',
      ].join('\n'),
    )
    hub.fetch.mockImplementation(async (p: string, i?: RequestInit) => {
      const res = await mockHubFetch(p, i)
      if (p !== '/entries' || (i?.method ?? 'GET') !== 'GET') return res
      const view = (await res.json()) as EntriesView
      view.rows.push({ source: 'main', index: 1, kind: 'pem', name: 'root', entry: { pem: 'root', data: `-----BEGIN PRIVATE KEY-----\n${SECRET}\n-----END PRIVATE KEY-----\n` } })
      return new Response(JSON.stringify(view), { status: 200 })
    })
    const w = await mountView()
    expect(rowsIn(w, 'certificate-sources').map((r) => r.get('.certificate-name').text())).toEqual(['edge', 'le'])
    expect(rowsIn(w, 'pems').map((r) => r.get('.certificate-name').text())).toEqual(['root', 'ca'])
    // A row says where it's from only when that isn't the panel.
    expect(rowsIn(w, 'pems').map((r) => r.findAll('[data-test="certificate-source"]').map((c) => c.text()))).toEqual([['main.yaml'], []])
    expect(rowNamed(w, 'edge').get('[data-test="certificate-kind"]').text()).toBe('Files')
    expect(rowNamed(w, 'le').get('[data-test="certificate-kind"]').text()).toBe('ACME')
    expect(rowNamed(w, 'ca').get('[data-test="certificate-kind"]').text()).toBe('PEM')
    expect(rowNamed(w, 'edge').get('[data-test="certificate-summary"]').text()).toBe('/etc/signalbox/edge.crt · /etc/signalbox/edge.key')
    expect(rowNamed(w, 'le').get('[data-test="certificate-summary"]').text()).toBe('vpn.example.com, www.example.com · HTTP-01')
    // A relative path, with where shoes reads it from.
    expect(rowNamed(w, 'ca').get('[data-test="certificate-summary"]').text()).toBe('certs/ca.pem → /etc/signalbox/certs/ca.pem')
    // PEM text is never shown, only what it holds.
    expect(rowNamed(w, 'root').get('[data-test="certificate-summary"]').text()).toBe('PEM text · a private key')
    expect(w.text()).not.toContain(SECRET)
    // Their users, by shape: a TLS target's source, a QUIC listener's, a client CA.
    expect(rowNamed(w, 'edge').get('[data-test="certificate-used-by"]').text()).toContain('listener tls-in')
    expect(rowNamed(w, 'le').get('[data-test="certificate-used-by"]').text()).toContain('listener hy')
    expect(rowNamed(w, 'ca').get('[data-test="certificate-used-by"]').text()).toContain('listener tls-in')
    expect(rowNamed(w, 'root').find('[data-test="certificate-used-by"]').exists()).toBe(false)
    // An ACME row links to Logs, where shoes reports issuance.
    expect(rowNamed(w, 'le').get('[data-test="certificate-logs"]').attributes('data-to')).toBe('/logs?q=certificate%20source%20le')
    expect(rowNamed(w, 'edge').find('[data-test="certificate-logs"]').exists()).toBe(false)
    // main.yaml is read-only, the YAML editor's offers Adopt, the panel's open their form.
    expect(rowNamed(w, 'root').text()).toContain('Read-only')
    expect(rowNamed(w, 'root').find('button').exists()).toBe(false)
    expect(rowNamed(w, 'le').find('[data-test="action-adopt"]').exists()).toBe(true)
    expect(rowNamed(w, 'edge').find('[data-test="action-edit"]').exists()).toBe(true)
    // A PEM file shoes reads offers a reload, in a panel row's More menu; a files source rotates on its own.
    expect(await rowMenu(rowNamed(w, 'ca'))).toEqual(['toggle', 'reload', 'to-yaml', 'delete'])
    expect(await rowMenu(rowNamed(w, 'edge'))).toEqual(['toggle', 'to-yaml', 'delete'])

    // Deleting one in use warns with its users.
    await chooseRowAction(rowNamed(w, 'edge'), 'delete')
    await settle()
    expect(w.find('.review-title').text()).toBe('Delete certificate source edge')
    expect(w.get('.review-dialog [data-test="exit-warning"]').text()).toContain('listener tls-in (Panel)')
  })

  it('warns before turning off a PEM in use, and on renaming a source in use', async () => {
    await hubWrite('/entries', 'POST', { entry: edge })
    await hubWrite('/entries', 'POST', { entry: ca })
    await hubWrite('/entries', 'POST', { entry: tlsIn })
    const w = await mountView()
    await chooseRowAction(rowNamed(w, 'ca'), 'toggle')
    await settle()
    expect(w.find('.review-title').text()).toBe('Disable PEM ca')
    const warning = w.get('.review-dialog [data-test="exit-warning"]')
    expect(warning.text()).toContain('then turn ca off')
    expect(warning.text()).toContain('listener tls-in (Panel)')
    await w.get('.review-dialog [data-test="cancel"]').trigger('click')
    await settle()
    await rowNamed(w, 'edge').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-field="certificate_source"] input').setValue('edge2')
    await $(w, 'form-save').trigger('click')
    await settle()
    const rename = $(w, 'form-rename-warning')
    expect(rename.text()).toContain('add it again as edge2, move these entries to edge2, then delete edge')
    expect(rename.text()).toContain('listener tls-in (Panel)')
  })

  it('adds a files source and an ACME source through the review dialog', async () => {
    const w = await mountView()
    await addStart(w, 'files', 'edge')
    expect(w.get('#certificates-form-title').text()).toBe('New certificate source')
    await w.get('[data-field="cert"] input').setValue('/etc/signalbox/edge.crt')
    await w.get('[data-field="key"] input').setValue('/etc/signalbox/edge.key')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').text()).toBe('Add certificate source edge')
    await confirmReview(w)
    expect(posted()).toEqual([edge])
    expect(await history()).toContain('Add certificate edge')
    expect(rowNamed(w, 'edge').find('[data-test="certificate-source"]').exists()).toBe(false)

    await addStart(w, 'acme', 'le')
    // Staging first, as the help advises: production is one choice away.
    expect(valueOf(w, '[data-acme-directory]')).toBe('staging')
    await w.get('[data-acme-directory]').setValue('letsencrypt')
    await settle()
    await w.get('[data-field="domains"] input').setValue('vpn.example.com')
    await w.get('[data-acme-contact="0"]').setValue('ops@example.com')
    expect(w.get('[data-acme-terms-link]').attributes('href')).toBe(TERMS)
    await w.get('[data-acme-accept]').setValue(true)
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').text()).toBe('Add certificate source le')
    await confirmReview(w)
    expect(posted().at(-1)).toEqual({
      certificate_source: 'le',
      type: 'acme',
      domains: ['vpn.example.com'],
      directory_url: LE,
      contacts: ['mailto:ops@example.com'],
      challenge: { type: 'http01', listen: ['0.0.0.0:80'] },
      terms_of_service: TERMS,
      state_dir: '/var/lib/signalbox/acme/le',
    })
    expect(rowsIn(w, 'certificate-sources').map((r) => r.get('.certificate-name').text())).toEqual(['edge', 'le'])

    // A PEM pasted as text: kept out of view once entered.
    await addStart(w, 'pem', 'root')
    await w.get('[data-pem-mode]').setValue('data')
    await w.get('[data-field="data"] textarea').setValue(`-----BEGIN CERTIFICATE-----\n${SECRET}\n-----END CERTIFICATE-----\n`)
    await w.get('[data-pem-hide]').trigger('click')
    expect(w.find('[data-field="data"] textarea').exists()).toBe(false)
    expect(w.get('[data-pem-summary]').text()).toBe('PEM text · 1 certificate')
    expect(w.get('[data-test="certificates-form"]').text()).not.toContain(SECRET)

    // The review diff of panel.shoes.yaml hides it too, until Show.
    await $(w, 'form-save').trigger('click')
    await settle()
    await vi.dynamicImportSettled()
    await settle()
    const review = () => w.get('.review-dialog .review')
    await showChanges(w)
    expect(review().get('[data-test="diff-title"]').text()).toBe('Changes to panel.shoes.yaml')
    expect(review().get('.diff-stub').text()).toContain('pem: root')
    expect(review().text()).not.toContain(SECRET)
    await review().get('[data-test="show-secrets"]').trigger('click')
    expect(review().text()).toContain(SECRET)
  })

  it('flags a duplicate name in its own kind only, not the edited row', async () => {
    await hubWrite('/entries', 'POST', { entry: edge })
    await hubWrite('/entries', 'POST', { entry: { ...edge, certificate_source: 'spare' } })
    await hubWrite('/entries', 'POST', { entry: ca })
    const w = await mountView()
    await rowNamed(w, 'edge').get('[data-test="action-edit"]').trigger('click')
    await settle()
    const name = () => w.get('[data-field="certificate_source"]')
    const input = name().get('input')
    await input.setValue('spare')
    expect(name().get('.field-problem').text()).toBe('Another entry is already named spare.')
    // A PEM's name is another namespace.
    await input.setValue('ca')
    expect(name().find('.field-problem').exists()).toBe(false)
    await input.setValue('edge')
    expect(name().find('.field-problem').exists()).toBe(false)
  })

  it('terms are written only after accepting, and a failed fetch offers paste', async () => {
    const w = await mountView()
    await addStart(w, 'acme', 'le')
    const value = () => (w.findComponent({ name: 'EntryForm' }).props('modelValue') as Obj)
    expect(value().directory_url).toBe(STAGING)
    expect(generated()).toEqual([{ directory_url: STAGING }])
    expect(w.get('[data-acme-terms-link]').attributes('href')).toBe(TERMS)
    expect('terms_of_service' in value()).toBe(false)
    await w.get('[data-acme-accept]').setValue(true)
    expect(value().terms_of_service).toBe(TERMS)
    await w.get('[data-acme-accept]').setValue(false)
    expect('terms_of_service' in value()).toBe(false)
    await w.get('[data-acme-accept]').setValue(true)

    // Another directory: the accepted terms were the other CA's, so they go.
    await w.get('[data-acme-directory]').setValue('other')
    // Typing (input only): the terms are fetched once the URL is left, not on every keystroke.
    const url = w.get('[data-acme-directory-url]')
    ;(url.element as HTMLInputElement).value = 'https://unreachable.example/directory'
    await url.trigger('input')
    expect(generated()).toEqual([{ directory_url: STAGING }])
    await w.get('[data-acme-directory-url]').trigger('change')
    await settle()
    expect(generated().at(-1)).toEqual({ directory_url: 'https://unreachable.example/directory' })
    expect(value().directory_url).toBe('https://unreachable.example/directory')
    expect('terms_of_service' in value()).toBe(false)
    // ... and the form says so, politely.
    expect(w.get('[data-acme-terms-cleared]').attributes('role')).toBe('status')
    expect(w.get('[data-acme-terms-cleared]').text()).toBe('The directory changed, so the terms you accepted were removed.')
    expect(w.get('[data-acme-terms-error]').text()).toContain("couldn't connect to unreachable.example: failed to lookup address information")
    await w.get('[data-acme-terms-paste]').setValue('https://ca.example/terms')
    expect('terms_of_service' in value()).toBe(false)
    await w.get('[data-acme-accept]').setValue(true)
    expect(value().terms_of_service).toBe('https://ca.example/terms')
  })

  it("refuses a save while the CA's known terms aren't accepted", async () => {
    const w = await mountView()
    await addStart(w, 'acme', 'le')
    await w.get('[data-field="domains"] input').setValue('vpn.example.com')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').exists()).toBe(false)
    expect(posted()).toEqual([])
    expect(w.get('[data-field="terms_of_service"] .field-problem').text()).toBe("Accept the CA's terms to save.")
    await w.get('[data-acme-accept]').setValue(true)
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').text()).toBe('Add certificate source le')
  })

  it('saves unknown terms with a warning, and refuses a pasted URL left unaccepted', async () => {
    const w = await mountView()
    await addStart(w, 'acme', 'le')
    await w.get('[data-field="domains"] input').setValue('vpn.example.com')
    await w.get('[data-acme-directory]').setValue('other')
    await w.get('[data-acme-directory-url]').setValue('https://unreachable.example/directory')
    await w.get('[data-acme-directory-url]').trigger('change')
    await settle()
    expect(w.get('[data-acme-terms-unknown]').text()).toContain("shoes can't get a certificate until the CA's terms are accepted here")

    // A pasted URL isn't dropped silently: accept it or clear it.
    await w.get('[data-acme-terms-paste]').setValue('https://ca.example/terms')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').exists()).toBe(false)
    expect(w.get('[data-field="terms_of_service"] .field-problem').text()).toBe('Accept the pasted terms, or clear the field, to save.')

    await w.get('[data-acme-terms-paste]').setValue('')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').text()).toBe('Add certificate source le')
    await confirmReview(w)
    expect(posted().at(-1)!.directory_url).toBe('https://unreachable.example/directory')
    expect('terms_of_service' in posted().at(-1)!).toBe(false)
  })

  it('opens stored terms without a fetch; Check again flags terms that changed', async () => {
    const OLD = 'https://letsencrypt.org/documents/LE-SA-v1.4-April-3-2024.pdf'
    const le: Obj = {
      certificate_source: 'le',
      type: 'acme',
      domains: ['vpn.example.com'],
      directory_url: LE,
      terms_of_service: OLD,
      challenge: { type: 'http01', listen: ['0.0.0.0:80'] },
      state_dir: '/var/lib/signalbox/acme/le',
    }
    await hubWrite('/entries', 'POST', { entry: le })
    const w = await mountView()
    await rowNamed(w, 'le').get('[data-test="action-edit"]').trigger('click')
    await settle()
    expect(generated()).toEqual([])
    expect(w.get('[data-acme-terms-link]').attributes('href')).toBe(OLD)
    expect((w.get('[data-acme-accept]').element as HTMLInputElement).checked).toBe(true)
    expect(w.find('[data-acme-terms-error]').exists()).toBe(false)

    await w.get('[data-acme-terms-retry]').trigger('click')
    await settle()
    expect(generated()).toEqual([{ directory_url: LE }])
    expect(w.get('[data-acme-terms-stale]').text()).toContain(OLD)
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').exists()).toBe(false)
    expect(w.get('[data-field="terms_of_service"] .field-problem').text()).toBe("The CA's terms changed. shoes won't get a certificate until you accept the new ones.")
    await w.get('[data-acme-accept]').setValue(true)
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').text()).toBe('Save certificate source le')
  })

  it('changing ACME domains proposes a new state_dir', async () => {
    const le: Obj = {
      certificate_source: 'le',
      type: 'acme',
      domains: ['vpn.example.com'],
      directory_url: LE,
      terms_of_service: TERMS,
      challenge: { type: 'tls_alpn01' },
      state_dir: '/var/lib/signalbox/acme/le',
    }
    await hubWrite('/entries', 'POST', { entry: le })
    await hubWrite('/entries', 'POST', { entry: { ...le, certificate_source: 'other', state_dir: '/var/lib/signalbox/acme/le-2' } })
    const w = await mountView()
    await rowNamed(w, 'le').get('[data-test="action-edit"]').trigger('click')
    await settle()
    const state = () => valueOf(w, '[data-field="state_dir"] input')
    expect(state()).toBe('/var/lib/signalbox/acme/le')
    expect(w.find('[data-acme-state-note]').exists()).toBe(false)
    // shoes refuses old state for new domains: a directory no other source has.
    await w.get('[data-field="domains"] input').setValue('www.example.com')
    expect(state()).toBe('/var/lib/signalbox/acme/le-3')
    expect(w.get('[data-acme-state-note]').text()).toContain('/var/lib/signalbox/acme/le-3')
    // Back to the domains it had: back to its directory.
    await w.get('[data-field="domains"] input').setValue('vpn.example.com')
    expect(state()).toBe('/var/lib/signalbox/acme/le')
    // The directory changes it too, and keeps the terms' fetch in step.
    await w.get('[data-acme-directory]').setValue('staging')
    await settle()
    expect(state()).toBe('/var/lib/signalbox/acme/le-3')
    // A directory the operator typed is theirs.
    await w.get('[data-field="state_dir"] input').setValue('/srv/acme/le')
    await w.get('[data-acme-directory]').setValue('letsencrypt')
    expect(state()).toBe('/srv/acme/le')
  })

  it('hides the page without forms-certificates', async () => {
    const { default: router } = await import('../../router')
    const route = router.getRoutes().find((r) => r.name === 'certificates')!
    expect(route.path).toBe('/certificates')
    expect(route.meta.feature).toBe('forms-certificates')
    expect(typeof route.components?.default).toBe('function')
  })
})

describe('CertificatesView: stale saves and focus after review', () => {
  it('names the row in a stale save when the newer revision changed it', async () => {
    await hubWrite('/entries', 'POST', { entry: edge })
    const w = await mountView()
    await rowNamed(w, 'edge').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-field="certificate_source"] input').setValue('edge2')
    await hubWrite('/entries/1', 'PUT', { entry: { ...edge, certificate_source: 'theirs' } })
    await expectStaleSave(w, true)
  })

  it('returns focus to Save after Escape or Cancel, and to the row after Apply', async () => {
    await hubWrite('/entries', 'POST', { entry: edge })
    const w = await mountView()
    const edit = () => w.findAll('[data-test="certificate-row"]')[0].get('[data-test="action-edit"]').element
    ;(edit() as HTMLElement).focus()
    await rowNamed(w, 'edge').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-field="certificate_source"] input').setValue('edge2')
    await expectSaveFocusReturn(w, edit)
  })
})

describe('CertificatesView: an edited row\'s draft', () => {
  it('shows in the list after a reload, with Resume and Discard', async () => {
    await hubWrite('/entries', 'POST', { entry: edge })
    await expectRowDraft({ page: 'certificates', id: 1, mount: () => mountView(), row: (w) => rowNamed(w, 'edge') })
  })

  describe('validity (spec 36)', () => {
    const WITH = [...FEATURES, 'certificate-status']
    const direct: Obj = {
      name: 'direct',
      address: '0.0.0.0:8444',
      protocol: { type: 'tls', tls_targets: { 'a.example': { cert: '/etc/ssl/soon.pem', key: '/etc/ssl/a.key', protocol: { type: 'trojan', password: 'p' } } } },
    }

    it('says until when, on the source and on a file a listener names', async () => {
      await hubWrite('/entries', 'POST', { entry: edge })
      await hubWrite('/entries', 'POST', { entry: ca })
      await hubWrite('/entries', 'POST', { entry: tlsIn })
      await hubWrite('/entries', 'POST', { entry: direct })
      const w = await mountView(WITH)
      expect(rowNamed(w, 'edge').get('[data-test="certificate-validity"]').text()).toContain('Valid until')
      // A PEM no listener serves isn't read: it may be a key.
      expect(rowNamed(w, 'ca').find('[data-test="certificate-validity"]').exists()).toBe(false)
      const rows = $(w, 'direct-certificates').findAll('[data-test="direct-certificate"]')
      expect(rows).toHaveLength(1)
      expect(rows[0].text()).toContain('/etc/ssl/soon.pem')
      expect(rows[0].text()).toContain('in 6 days')
      expect(rows[0].get('.link-stub').attributes('data-to')).toBe('listeners')
      expect(rows[0].get('.link-stub').text()).toContain('direct')
    })

    it('asks again after a change, and drops the dates when the hub has none', async () => {
      await hubWrite('/entries', 'POST', { entry: edge })
      const w = await mountView(WITH)
      const asked = () => hub.fetch.mock.calls.filter(([p]) => p === '/certificates').length
      const before = asked()
      hub.fetch.mockImplementation((p: string, i?: RequestInit) => (p === '/certificates' ? Promise.resolve(new Response('{}', { status: 500 })) : mockHubFetch(p, i)))
      await chooseRowAction(rowNamed(w, 'edge'), 'toggle')
      await settle()
      await confirmReview(w)
      expect(asked()).toBeGreaterThan(before)
      expect($(w, 'validity-error').exists()).toBe(true)
      expect($(w, 'certificate-validity').exists()).toBe(false)
    })

    it('says in the review that nobody can connect with an expired one', async () => {
      await hubWrite('/entries', 'POST', { entry: { ...edge, certificate_source: 'expired' } })
      const w = await mountView()
      await chooseRowAction(rowNamed(w, 'expired'), 'toggle')
      await settle()
      expect(w.find('.review-dialog [data-test="confirm"]').exists()).toBe(true)
      expect($(w, 'review-certificates').exists()).toBe(false)
      await confirmReview(w)
      await chooseRowAction(rowNamed(w, 'expired'), 'toggle')
      await settle()
      expect($(w, 'review-certificates').text()).toContain("Devices can't connect with it until it's renewed.")
    })

    it('asks nothing of an older hub', async () => {
      await hubWrite('/entries', 'POST', { entry: direct })
      const w = await mountView()
      expect(hub.fetch.mock.calls.some(([p]) => p === '/certificates')).toBe(false)
      expect($(w, 'direct-certificates').exists()).toBe(false)
    })
  })
})
