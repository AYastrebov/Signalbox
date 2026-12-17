import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import en from '../../i18n/locales/en/forms.json'
import ru from '../../i18n/locales/ru/forms.json'
import { acmeRules, certSourceRules, identityRules, pemRules, type CertificateContext } from '../certificate-rules'
import type { FieldProblem } from '../rules'

type E = Record<string, unknown>
const show = (ps: FieldProblem[]) => ps.map((p) => `${p.path}:${p.messageKey}`)
const c = (key: string) => `forms.problem.cert.${key}`

const LE = 'https://acme-v02.api.letsencrypt.org/directory'
const acme = (extra: E = {}, name = 'le'): E => ({
  certificate_source: name,
  type: 'acme',
  domains: ['example.com', 'www.example.com'],
  directory_url: LE,
  contacts: ['mailto:ops@example.com'],
  challenge: { type: 'http01', listen: ['0.0.0.0:80'] },
  state_dir: `/var/lib/signalbox/acme/${name}`,
  ...extra,
})
const files = (extra: E = {}): E => ({ certificate_source: 'f', type: 'files', cert: '/etc/ssl/a.crt', key: '/etc/ssl/a.key', ...extra })

/** A TCP TLS listener with these targets, each bound to a source. */
const tlsServer = (targets: Record<string, string>, def?: string, extra: E = {}): E => ({
  name: 'web',
  address: '0.0.0.0:443',
  protocol: {
    type: 'tls',
    tls_targets: Object.fromEntries(Object.entries(targets).map(([sni, source]) => [sni, { certificate_source: source, protocol: { type: 'trojan', password: 'p' } }])),
    ...(def ? { default_tls_target: { certificate_source: def, protocol: { type: 'trojan', password: 'p' } } } : {}),
  },
  ...extra,
})

const ctx = (sources: E[], servers: E[] = [], pems: string[] = []): CertificateContext => ({
  sources: new Map(sources.map((s) => [s.certificate_source as string, s])),
  servers,
  pems,
})

describe('certSourceRules', () => {
  const keys = (e: E, pems: string[] = []) => show(certSourceRules(e, { pems }))

  it('a sound files source and a sound ACME source pass', () => {
    expect(keys(files())).toEqual([])
    expect(keys(acme())).toEqual([])
    expect(keys(acme({ challenge: { type: 'tls_alpn01' }, contacts: [], terms_of_service: 'https://letsencrypt.org/terms.pdf' }))).toEqual([])
  })

  it('"invalid or duplicate certificate_source name" for the characters and the length (certificates/mod.rs:571-583)', () => {
    expect(keys(files({ certificate_source: 'my cert' }))).toEqual([`certificate_source:${c('name')}`])
    expect(keys(files({ certificate_source: '' }))).toEqual([`certificate_source:${c('name')}`])
    expect(keys(files({ certificate_source: 'a'.repeat(129) }))).toEqual([`certificate_source:${c('name')}`])
    expect(keys(files({ certificate_source: 'A-z_0.9' }))).toEqual([])
  })

  it('files: "file source requires cert/key paths" (mod.rs:587-592)', () => {
    expect(keys(files({ cert: '' }))).toEqual(['cert:forms.problem.required'])
  })

  it('files: "requires a file path, not inline material" (mod.rs:40-52)', () => {
    expect(keys(files({ cert: '-----BEGIN CERTIFICATE-----\nMII' }))).toEqual([`cert:${c('inline')}`])
    expect(keys(files({ key: 'a\nb' }))).toEqual([`key:${c('inline')}`])
    expect(keys(acme({ ca_cert: '  -----BEGIN CERTIFICATE-----' }))).toEqual([`ca_cert:${c('inline')}`])
  })

  it('files: a PEM entry name is no file path (shoes reads it as one, and the check fails to open it)', () => {
    expect(keys(files({ cert: 'my-cert' }), ['my-cert'])).toEqual([`cert:${c('pemName')}`])
  })

  it('"ACME requires 1 to 100 explicit domains" (mod.rs:437-439)', () => {
    expect(keys(acme({ domains: [] }))).toEqual([`domains:${c('domainsCount')}`])
    expect(keys(acme({ domains: Array.from({ length: 101 }, (_, i) => `d${i}.example.com`) }))).toEqual([`domains:${c('domainsCount')}`])
  })

  it('"ACME domains must be unique lowercase ASCII DNS names; wildcards and IPs are not supported" (mod.rs:440-461)', () => {
    expect(keys(acme({ domains: ['*.example.com', 'Example.com', 'localhost', '192.0.2.1', '-a.example.com', 'ok.example.com', 'ok.example.com'] }))).toEqual([
      `domains.0:${c('domain')}`,
      `domains.1:${c('domain')}`,
      `domains.2:${c('domain')}`,
      `domains.3:${c('domain')}`,
      `domains.4:${c('domain')}`,
      `domains.6:${c('domain')}`,
    ])
  })

  it('"ACME requires HTTPS (HTTP is allowed only for a numeric loopback test CA), without credentials or fragments" (acme.rs:30-55)', () => {
    expect(keys(acme({ directory_url: 'http://acme.example/directory' }))).toEqual([`directory_url:${c('directory')}`])
    expect(keys(acme({ directory_url: 'https://u:p@acme.example/directory' }))).toEqual([`directory_url:${c('directory')}`])
    expect(keys(acme({ directory_url: 'https://acme.example/directory#x' }))).toEqual([`directory_url:${c('directory')}`])
    expect(keys(acme({ directory_url: 'not a url' }))).toEqual([`directory_url:${c('directory')}`])
    expect(keys(acme({ directory_url: 'http://127.0.0.1:14000/dir' }))).toEqual([])
    expect(keys(acme({ directory_url: 'http://[::1]:14000/dir' }))).toEqual([])
    expect(keys(acme({ directory_url: 'http://localhost:14000/dir' }))).toEqual([`directory_url:${c('directory')}`])
  })

  it('"ACME requires state_dir; terms_of_service must not be empty when specified" (mod.rs:426-436)', () => {
    expect(keys(acme({ state_dir: '' }))).toEqual(['state_dir:forms.problem.required'])
    expect(keys(acme({ terms_of_service: '' }))).toEqual([`terms_of_service:${c('terms')}`])
    expect(keys(acme({ terms_of_service: null }))).toEqual([])
  })

  it('"ACME contacts must be mailto: URLs" (mod.rs:462-468)', () => {
    expect(keys(acme({ contacts: ['ops@example.com', 'mailto:a@example.com'] }))).toEqual([`contacts.0:${c('contact')}`])
  })

  it('"HTTP-01 requires explicit listen addresses with nonzero ports" (mod.rs:469-475)', () => {
    expect(keys(acme({ challenge: { type: 'http01', listen: [] } }))).toEqual([`challenge.listen:${c('listenCount')}`])
    expect(keys(acme({ challenge: { type: 'http01', listen: Array.from({ length: 17 }, (_, i) => `0.0.0.0:${80 + i}`) } }))).toEqual([`challenge.listen:${c('listenCount')}`])
    expect(keys(acme({ challenge: { type: 'http01', listen: ['0.0.0.0:0', 'h.example:80', '[::]:80'] } }))).toEqual([`challenge.listen.0:${c('listen')}`, `challenge.listen.1:${c('listen')}`])
  })
})

describe('acmeRules', () => {
  it('"ACME sources must have distinct state_dir paths" (mod.rs:600-603)', () => {
    const a = acme()
    const b = acme({ state_dir: a.state_dir, challenge: { type: 'tls_alpn01' } }, 'b')
    expect(show(acmeRules(b, ctx([a, b], [tlsServer({ 'example.com': 'b', 'www.example.com': 'b' })])))).toEqual([`state_dir:${c('stateDirShared')}`])
  })

  it('compares state_dir resolved (runtime.rs:165-170 canonicalizes): ./x and x, a trailing slash, the config dir', () => {
    const servers = [tlsServer({ 'example.com': 'b', 'www.example.com': 'b' })]
    const shared = [`state_dir:${c('stateDirShared')}`]
    const pair = (mine: string, theirs: string, configDir?: string) => {
      const a = acme({ state_dir: theirs })
      const b = acme({ state_dir: mine, challenge: { type: 'tls_alpn01' } }, 'b')
      return show(acmeRules(b, { ...ctx([a, b], servers), configDir }))
    }
    expect(pair('./acme/le', 'acme/le')).toEqual(shared)
    expect(pair('/var/lib/acme/le/', '/var/lib/acme/le')).toEqual(shared)
    expect(pair('/var/lib//acme/./le', '/var/lib/acme/le')).toEqual(shared)
    expect(pair('acme/le', '/etc/signalbox/acme/le', '/etc/signalbox')).toEqual(shared)
    expect(pair('acme/le-2', 'acme/le')).toEqual([])
    expect(pair('acme/le', '/var/lib/acme/le', '/etc/signalbox')).toEqual([])
  })

  it('"HTTP-01 listen addresses overlap": the same port with the same or an unspecified IP (mod.rs:617-624, :755-757)', () => {
    const a = acme({ challenge: { type: 'http01', listen: ['192.0.2.1:80'] } })
    const b = acme({ challenge: { type: 'http01', listen: ['0.0.0.0:80'] } }, 'b')
    expect(show(acmeRules(b, ctx([a, b])))).toEqual([`challenge.listen.0:${c('listenOverlap')}`])
    const other = acme({ challenge: { type: 'http01', listen: ['192.0.2.2:80', '0.0.0.0:8080'] } })
    expect(acmeRules(acme({ challenge: { type: 'http01', listen: ['192.0.2.1:80'] } }, 'b'), ctx([other]))).toEqual([])
  })

  it('"HTTP-01 address conflicts with a TCP listener" (mod.rs:625-636; address.rs:344-359)', () => {
    const web = { name: 'plain', address: '0.0.0.0:80-90', protocol: { type: 'http' } }
    expect(show(acmeRules(acme(), ctx([], [web])))).toEqual([`challenge.listen.0:${c('listenListener')}`])
    const quic = { name: 'h2', address: '0.0.0.0:80', transport: 'quic', quic_settings: {}, protocol: { type: 'hysteria2' } }
    expect(acmeRules(acme(), ctx([], [quic]))).toEqual([])
    const elsewhere = { name: 'other', address: '192.0.2.5:80', protocol: { type: 'http' } }
    expect(acmeRules(acme({ challenge: { type: 'http01', listen: ['192.0.2.1:80'] } }), ctx([], [elsewhere]))).toEqual([])
  })

  it('"TLS target SNI is not in certificate_source ACME domains" (mod.rs:684-694), the default target exempt', () => {
    const a = acme()
    expect(show(acmeRules(a, ctx([a], [tlsServer({ 'example.com': 'le', 'api.example.com': 'le' })])))).toEqual([`domains:${c('sniUsed')}`])
    expect(acmeRules(a, ctx([a], [tlsServer({ 'example.com': 'le' }, 'le')]))).toEqual([])
  })

  it('"TLS-ALPN-01 requires an outer TCP TLS target covering every ACME domain" (mod.rs:697-736)', () => {
    const a = acme({ challenge: { type: 'tls_alpn01' } })
    expect(show(acmeRules(a, ctx([a], [tlsServer({ 'example.com': 'le' })])))).toEqual([`challenge:${c('alpnCoverage')}`])
    expect(acmeRules(a, ctx([a], [tlsServer({ 'example.com': 'le' }, 'le')]))).toEqual([])
    expect(acmeRules(a, ctx([a], [tlsServer({ 'example.com': 'le', 'www.example.com': 'le' })]))).toEqual([])
    // A QUIC listener or a Unix socket doesn't answer the challenge: both domains are uncovered.
    const both = [`challenge:${c('alpnCoverage')}`, `challenge:${c('alpnCoverage')}`]
    expect(show(acmeRules(a, ctx([a], [tlsServer({}, 'le', { transport: 'quic', quic_settings: {} })])))).toEqual(both)
    expect(show(acmeRules(a, ctx([a], [tlsServer({}, 'le', { address: undefined, path: '/run/tls.sock' })])))).toEqual(both)
  })

  it('a files source has no cross-entry checks', () => {
    expect(acmeRules(files(), ctx([files()]))).toEqual([])
  })
})

describe('pemRules', () => {
  it('"NamedPem must have either \'path\' or \'data\' field" and "cannot have both" (config/types/groups.rs:566-577)', () => {
    expect(show(pemRules({ pem: 'ca', path: 'ca.pem', data: '-----BEGIN' }))).toEqual([`data:${c('pemOne')}`])
    expect(show(pemRules({ pem: 'ca' }))).toEqual([`path:${c('pemOne')}`])
    expect(pemRules({ pem: 'ca', path: 'ca.pem' })).toEqual([])
    expect(pemRules({ pem: 'ca', data: '-----BEGIN CERTIFICATE-----\n' })).toEqual([])
  })

  it('a PEM needs a name, and a path or data that is not empty', () => {
    expect(show(pemRules({ pem: '', path: 'ca.pem' }))).toEqual(['pem:forms.problem.required'])
    expect(show(pemRules({ pem: 'ca', path: '' }))).toEqual(['path:forms.problem.required'])
  })
})

describe('identityRules', () => {
  const keys = (t: E, opts?: Parameters<typeof identityRules>[2]) => show(identityRules(t, 'tls_targets.example.com', opts))
  const at = 'tls_targets.example.com'

  it('"certificate_source cannot be combined with cert/key" (mod.rs:665-670)', () => {
    expect(keys({ certificate_source: 'le', cert: 'a.crt' })).toEqual([`${at}.certificate_source:forms.problem.identityBoth`])
  })

  it('"TLS/QUIC requires both cert and key, or certificate_source" (mod.rs:678-683)', () => {
    expect(keys({ cert: 'a.crt' })).toEqual([`${at}.key:forms.problem.identityPartial`])
    expect(keys({ key: 'a.key' })).toEqual([`${at}.cert:forms.problem.identityPartial`])
    expect(keys({})).toEqual([`${at}.certificate_source:forms.problem.identityMissing`])
    expect(keys({ cert: 'a.crt', key: 'a.key' })).toEqual([])
    expect(keys({ certificate_source: 'le' })).toEqual([])
  })

  it('"unknown certificate_source reference" (mod.rs:671-677) and an SNI outside the ACME domains (mod.rs:684-694)', () => {
    const sources = new Map<string, E>([['le', acme()]])
    expect(keys({ certificate_source: 'nope' }, { sources })).toEqual([`${at}.certificate_source:${c('unknownSource')}`])
    expect(keys({ certificate_source: 'le' }, { sources, sni: 'api.example.com' })).toEqual([`${at}.certificate_source:${c('sniOutside')}`])
    expect(keys({ certificate_source: 'le' }, { sources, sni: 'example.com' })).toEqual([])
    // The default target has no SNI.
    expect(keys({ certificate_source: 'le' }, { sources })).toEqual([])
  })
})

describe('certificate problem messages', () => {
  it('every key the certificate rules emit has English and Russian text', () => {
    // A variable keeps Vite from rewriting the URL into an asset path.
    const file = '../certificate-rules.ts'
    const src = readFileSync(new URL(file, import.meta.url), 'utf8')
    const ids = [...src.matchAll(/msg\('cert\.([A-Za-z0-9]+)'\)/g)].map((m) => m[1])
    expect(ids.length).toBeGreaterThan(15)
    for (const [code, messages] of [['en', en], ['ru', ru]] as const) {
      const cert = (messages.forms.problem as Record<string, unknown>).cert as Record<string, string>
      for (const id of ids) expect(cert?.[id], `${code}: forms.problem.cert.${id}`).toBeTruthy()
    }
  })
})
