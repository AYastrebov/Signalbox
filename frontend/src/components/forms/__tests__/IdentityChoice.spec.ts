// The TLS and QUIC identity (specs/27-protocol-forms.md, "Stage 4", the certificate picker):
// a certificate source or a certificate and key, never both and never one of the pair
// (certificates/mod.rs:720-769 at v0.3.7).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import EntryForm from '../EntryForm.vue'
import { field, schema } from './helpers'

vi.mock('../../../composables/useHubEntries', async () => {
  const h = await import('./helpers')
  return { useHubEntries: () => ({ generate: h.generate }) }
})

enableAutoUnmount(afterEach)

type Entry = Record<string, unknown>

const SOURCES = new Map<string, Entry>([
  ['edge', { certificate_source: 'edge', type: 'files', cert: '/etc/signalbox/edge.crt', key: '/etc/signalbox/edge.key' }],
  [
    'le',
    {
      certificate_source: 'le',
      type: 'acme',
      domains: ['vpn.example.com'],
      directory_url: 'https://acme-v02.api.letsencrypt.org/directory',
      state_dir: '/var/lib/signalbox/acme/le',
      challenge: { type: 'tls_alpn01' },
    },
  ],
])

function mountForm(
  entry: Entry,
  extra: Partial<{ certificateSources: Map<string, Entry>; pems: string[]; pemHolds: Map<string, 'cert' | 'key' | 'both' | 'unknown'>; fresh: boolean }> = {},
) {
  const wrapper = mount(EntryForm, {
    props: {
      modelValue: entry,
      schema,
      side: 'server' as const,
      existingNames: [],
      usedPorts: [],
      certificateSources: SOURCES,
      ...extra,
      'onUpdate:modelValue': (next: Entry) => wrapper.setProps({ modelValue: next }),
    },
    attachTo: document.body,
  })
  return wrapper
}

type Wrapper = ReturnType<typeof mountForm>
const emitted = (w: Wrapper) => ((w.emitted('update:modelValue') as Entry[][] | undefined) ?? []).map((e) => e[0])
const last = (w: Wrapper) => emitted(w).at(-1)
const problems = (w: Wrapper) => (w.emitted('problems')!.at(-1)![0] as { path: string; messageKey: string }[]).map((p) => [p.path, p.messageKey])
const valueOf = (w: Wrapper, sel: string) => (w.get(sel).element as HTMLInputElement | HTMLSelectElement).value

const hysteria = (quic: Entry): Entry => ({
  name: 'hy',
  address: '0.0.0.0:443',
  transport: 'quic',
  quic_settings: { alpn_protocols: ['h3'], ...quic },
  protocol: { type: 'hysteria2', password: 'p' },
})
const tlsTarget = (sni: string, target: Entry): Entry => ({
  name: 'tls-in',
  address: '0.0.0.0:443',
  protocol: { type: 'tls', tls_targets: { [sni]: { ...target, protocol: { type: 'trojan', password: 'p' } } } },
})

/** Every identity the form wrote: never a source with cert or key, never one of cert and key alone. */
function identities(w: Wrapper, pick: (e: Entry) => Entry) {
  for (const e of emitted(w)) {
    const id = pick(e)
    const source = 'certificate_source' in id
    const cert = 'cert' in id
    const key = 'key' in id
    expect(source && (cert || key), JSON.stringify(id)).toBe(false)
    expect(cert, JSON.stringify(id)).toBe(key)
  }
}

describe('IdentityChoice', () => {
  it('identity switch never writes source and cert together', async () => {
    const quic = { cert: '/etc/signalbox/hy.crt', key: '/etc/signalbox/hy.key' }
    const w = mountForm(hysteria(quic))
    const at = '[data-section="quic_settings"]'
    expect(valueOf(w, `${at} [data-identity-mode]`)).toBe('files')
    expect(valueOf(w, `${at} ${field('quic_settings.cert')} input`)).toBe('/etc/signalbox/hy.crt')
    expect(problems(w)).toEqual([])

    // To a source: cert and key leave the entry and wait in memory; the source is still to pick.
    await w.get(`${at} [data-identity-mode]`).setValue('source')
    expect(last(w)!.quic_settings).toEqual({ alpn_protocols: ['h3'] })
    expect(problems(w)).toContainEqual(['quic_settings.certificate_source', 'forms.problem.identityMissing'])
    const picker = w.get(`${at} [data-identity-source]`)
    expect(picker.findAll('option').map((o) => o.attributes('value'))).toEqual(['', 'edge', 'le'])
    await picker.setValue('edge')
    expect(last(w)!.quic_settings).toEqual({ alpn_protocols: ['h3'], certificate_source: 'edge' })
    expect(problems(w)).toEqual([])

    // Back: the pair comes back, the source goes; and the source comes back after that.
    await w.get(`${at} [data-identity-mode]`).setValue('files')
    expect(last(w)!.quic_settings).toEqual({ alpn_protocols: ['h3'], ...quic })
    await w.get(`${at} [data-identity-mode]`).setValue('source')
    expect(last(w)!.quic_settings).toEqual({ alpn_protocols: ['h3'], certificate_source: 'edge' })
    identities(w, (e) => e.quic_settings as Entry)

    // A TLS target: a fresh pair starts empty, and an ACME source must cover the server name.
    const t = mountForm(tlsTarget('other.example.com', { certificate_source: 'edge' }))
    const target = '[data-target="other.example.com"]'
    expect(valueOf(t, `${target} [data-identity-mode]`)).toBe('source')
    await t.get(`${target} [data-identity-source]`).setValue('le')
    expect(problems(t)).toContainEqual(['protocol.tls_targets.other.example.com.certificate_source', 'forms.problem.cert.sniOutside'])
    expect(t.get(`${target} [data-identity]`).text()).toContain("other.example.com isn't one of le's domains.")
    await t.get(`${target} [data-identity-mode]`).setValue('files')
    expect((last(t)!.protocol as Entry).tls_targets).toEqual({ 'other.example.com': { cert: '', key: '', protocol: { type: 'trojan', password: 'p' } } })
    await t.get(`${target} ${field('protocol.tls_targets.other.example.com.cert')} input`).setValue('/etc/signalbox/o.crt')
    expect(problems(t)).toContainEqual(['protocol.tls_targets.other.example.com.key', 'forms.problem.identityPartial'])
    identities(t, (e) => ((e.protocol as Entry).tls_targets as Record<string, Entry>)['other.example.com'])
  })

  it('an adopted target with both is flagged, not rewritten', async () => {
    const both = { certificate_source: 'edge', cert: '/etc/signalbox/a.crt', key: '/etc/signalbox/a.key' }
    const w = mountForm(hysteria(both))
    const at = '[data-section="quic_settings"]'
    // Nothing written on open; the problem shows at once, since the entry came with it.
    expect(emitted(w)).toEqual([])
    expect(problems(w)).toContainEqual(['quic_settings.certificate_source', 'forms.problem.identityBoth'])
    expect(valueOf(w, `${at} [data-identity-mode]`)).toBe('both')
    expect(w.get(`${at} [data-identity]`).text()).toContain('Use a certificate source or a certificate with its key, not both.')
    // Both halves stay on view, as they are.
    expect(valueOf(w, `${at} [data-identity-source]`)).toBe('edge')
    expect(valueOf(w, `${at} ${field('quic_settings.cert')} input`)).toBe('/etc/signalbox/a.crt')
    // An unrelated edit keeps them.
    await w.get(`${field('name')} input`).setValue('hy2')
    expect(last(w)!.quic_settings).toEqual({ alpn_protocols: ['h3'], ...both })
    // The operator picks one; the other waits in memory.
    await w.get(`${at} [data-identity-mode]`).setValue('files')
    expect(last(w)!.quic_settings).toEqual({ alpn_protocols: ['h3'], cert: '/etc/signalbox/a.crt', key: '/etc/signalbox/a.key' })
    await w.get(`${at} [data-identity-mode]`).setValue('source')
    expect(last(w)!.quic_settings).toEqual({ alpn_protocols: ['h3'], certificate_source: 'edge' })
    expect(w.find(`${at} [data-identity-mode] option[value="both"]`).exists()).toBe(false)
  })

  it('PEM names are offered in cert and key', async () => {
    const w = mountForm(hysteria({ cert: '', key: '' }), { pems: ['edge-cert', 'edge-key'] })
    for (const k of ['cert', 'key']) {
      const input = w.get(`${field(`quic_settings.${k}`)} input`)
      const list = w.get(`#${input.attributes('list')}`)
      expect(list.findAll('option').map((o) => o.attributes('value'))).toEqual(['edge-cert', 'edge-key'])
    }
    // Knowing what each holds, a certificate field isn't offered a private key, nor a key field a
    // certificate; a PEM file the panel never read is offered to both.
    const holds = new Map([['edge-cert', 'cert'], ['edge-key', 'key'], ['disk', 'unknown']] as const)
    const sorted = mountForm(hysteria({ cert: '', key: '' }), { pems: ['edge-cert', 'edge-key', 'disk'], pemHolds: new Map(holds) })
    const offered = (k: string) => {
      const input = sorted.get(`${field(`quic_settings.${k}`)} input`)
      return sorted.get(`#${input.attributes('list')}`).findAll('option').map((o) => o.attributes('value'))
    }
    expect(offered('cert')).toEqual(['edge-cert', 'disk'])
    expect(offered('key')).toEqual(['edge-key', 'disk'])
    // A client CA list takes them too.
    const mtls = mountForm(hysteria({ cert: 'a.crt', key: 'a.key', client_ca_certs: ['ca'] }), { pems: ['ca'] })
    const ca = mtls.get(`${field('quic_settings.client_ca_certs')} input`)
    expect(mtls.get(`#${ca.attributes('list')}`).findAll('option').map((o) => o.attributes('value'))).toEqual(['ca'])
    // A preset without an identity opens on the source picker when a source exists, and on the
    // pair when none does.
    const preset = mountForm(hysteria({}), { fresh: true })
    expect(valueOf(preset, '[data-section="quic_settings"] [data-identity-mode]')).toBe('source')
    const none = mountForm(hysteria({}), { fresh: true, certificateSources: new Map() })
    expect(valueOf(none, '[data-section="quic_settings"] [data-identity-mode]')).toBe('files')
    expect(none.find('[data-section="quic_settings"] [data-identity-source]').exists()).toBe(false)
  })

  it('the default TLS target is a card with the identity, as a named target is', async () => {
    const entry: Entry = { name: 'trojan', address: '0.0.0.0:443', protocol: { type: 'tls', default_tls_target: { protocol: { type: 'trojan', password: 'p' } } } }
    const w = mountForm(entry, { fresh: true })
    const card = '[data-target-default]'
    expect(w.find(`${card} [data-target-name]`).exists()).toBe(false)
    // A preset without an identity opens on the picker; the default target has no server name to check.
    expect(valueOf(w, `${card} [data-identity-mode]`)).toBe('source')
    await w.get(`${card} [data-identity-source]`).setValue('le')
    expect(((last(w)!.protocol as Entry).default_tls_target as Entry).certificate_source).toBe('le')
    expect(problems(w)).toEqual([])
    await w.get(`${card} button.ui-btn--danger`).trigger('click')
    expect('default_tls_target' in (last(w)!.protocol as Entry)).toBe(false)
    expect(w.find('[data-default-target-add]').exists()).toBe(true)
  })
})

describe('until when each source is valid (spec 36)', () => {
  it('stands beside its name, once the hub told', async () => {
    const [{ createPinia, setActivePinia }, { useSessionStore }, { flushPromises }, api] = await Promise.all([
      import('pinia'),
      import('../../../stores/session'),
      import('@vue/test-utils'),
      import('../../../lib/hub-api'),
    ])
    const certificate = { kind: 'files', state: 'expired', entry: { source: 'panel', id: 1, index: 0, name: 'edge' }, not_after: Date.UTC(2026, 11, 1, 12) / 1000 }
    const ask = vi.spyOn(api, 'hubFetch').mockImplementation(async () => new Response(JSON.stringify({ certificates: [certificate] })))
    setActivePinia(createPinia())
    const options = (w: Wrapper) => w.findAll('[data-identity-source] option').map((o) => o.text())

    const older = mountForm(tlsTarget('a.example', { certificate_source: 'edge' }))
    await flushPromises()
    expect(ask).not.toHaveBeenCalled()
    expect(options(older)).toContain('edge · Files')
    older.unmount()

    useSessionStore().features = ['certificate-status']
    const w = mountForm(tlsTarget('a.example', { certificate_source: 'edge' }))
    await flushPromises()
    expect(options(w)).toContain('edge · Files · expired Dec 1, 2026')
    expect(options(w)).toContain('le · ACME: vpn.example.com')
    ask.mockRestore()
    setActivePinia(undefined)
  })
})
