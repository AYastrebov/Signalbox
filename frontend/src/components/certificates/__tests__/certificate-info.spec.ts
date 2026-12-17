import { describe, expect, it } from 'vitest'
import type { EntryRow } from '../../../types/hub'
import { resolvedPath } from '../../../lib/paths'
import { isPemFile, pemContents, pemFits, pemHolds, summary, usedBy } from '../certificate-info'

const row = (kind: string, entry: Record<string, unknown>, source: EntryRow['source'] = 'panel', id = 1): EntryRow =>
  ({ source, id, index: id - 1, kind, entry, enabled: true }) as EntryRow
const DIRS = { config: '/etc/signalbox', data: '/var/lib/signalbox' }

describe('certificate-info', () => {
  it('finds the entries that use a source or a PEM, by shape, never a certificate entry', () => {
    const rows = [
      row('certificate_source', { certificate_source: 'edge', type: 'files', cert: 'ca', key: '/k' }, 'panel', 1),
      row('pem', { pem: 'ca', path: 'ca.pem' }, 'panel', 2),
      row('server', { name: 'quic', quic_settings: { certificate_source: 'edge' } }, 'panel', 3),
      row('server', { name: 'tls', protocol: { type: 'tls', default_tls_target: { cert: 'ca', key: 'k.pem', protocol: { type: 'socks' } } } }, 'custom', 4),
      row('server', { name: 'mtls', protocol: { type: 'tls', tls_targets: { a: { certificate_source: 'other', client_ca_cert: 'ca' } } } }, 'main', 5),
      row('client_group', { client_group: 'out', client_proxies: [{ protocol: { type: 'tls', cert: 'ca', key: 'ca' } }] }, 'panel', 6),
    ]
    expect(usedBy(rows, 'certificate_source', 'edge').map((r) => r.entry?.name)).toEqual(['quic'])
    // A files source's own paths aren't PEM lookups (certificates/mod.rs:587-597).
    expect(usedBy(rows, 'pem', 'ca').map((r) => r.entry?.name ?? r.entry?.client_group)).toEqual(['tls', 'mtls', 'out'])
  })

  it('sums a row up without showing PEM text', () => {
    expect(summary(row('pem', { pem: 'a', path: './certs/a.pem' }), DIRS)).toBe('./certs/a.pem → /etc/signalbox/certs/a.pem')
    expect(summary(row('pem', { pem: 'a', path: '/abs/a.pem' }), DIRS)).toBe('/abs/a.pem')
    expect(summary(row('pem', { pem: 'a', path: 'a.pem' }), null)).toBe('a.pem')
    const chain = '-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----\n-----BEGIN CERTIFICATE-----\nBBB\n-----END CERTIFICATE-----\n-----BEGIN EC PRIVATE KEY-----\nCCC\n-----END EC PRIVATE KEY-----\n'
    expect(summary(row('pem', { pem: 'a', data: chain }), DIRS)).toBe('PEM text · 2 certificates · a private key')
    expect(pemContents('junk')).toBe('PEM text · no PEM blocks')
    expect(summary(row('certificate_source', { certificate_source: 'x', type: 'acme', domains: [], challenge: { type: 'tls_alpn01' } }), DIRS)).toBe('No domains yet · TLS-ALPN-01')
    expect(resolvedPath('', DIRS)).toBeNull()
    expect(isPemFile(row('pem', { pem: 'a', path: 'a.pem' }))).toBe(true)
    expect(isPemFile(row('pem', { pem: 'a', data: chain }))).toBe(false)
  })

  it('knows what each PEM holds, so a field is offered only what fits', () => {
    const cert = '-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----\n'
    const key = '-----BEGIN EC PRIVATE KEY-----\nCCC\n-----END EC PRIVATE KEY-----\n'
    const holds = pemHolds([
      row('pem', { pem: 'c', data: cert }, 'panel', 1),
      row('pem', { pem: 'k', data: key }, 'panel', 2),
      row('pem', { pem: 'both', data: cert + key }, 'custom', 3),
      row('pem', { pem: 'file', path: 'x.pem' }, 'main', 4),
    ])
    expect(Object.fromEntries(holds)).toEqual({ c: 'cert', k: 'key', both: 'both', file: 'unknown' })
    const offered = (want: 'cert' | 'key') => [...holds.keys()].filter((n) => pemFits(holds.get(n), want))
    expect(offered('cert')).toEqual(['c', 'both', 'file'])
    expect(offered('key')).toEqual(['k', 'both', 'file'])
  })
})
