// What the Certificates page derives from `GET entries` rows (specs/27-protocol-forms.md,
// "Stage 4", Certificates): every certificate source and PEM by name, a row's kind and one-line
// summary, and the entries that use one, found by shape. Facts from shoes v0.3.6:
// - a TLS target's and a server `quic_settings`' `certificate_source` names a source
//   (src/certificates/mod.rs:645-694); nothing else does;
// - a PEM's name is looked up wherever shoes reads PEM material: `cert`, `key` and
//   `client_ca_certs` (alias `client_ca_cert`) on TLS targets, `quic_settings`, ShadowTLS
//   handshakes and clients' TLS (src/config/pem.rs:191-500, resolved at mod.rs:638-643). A
//   certificate source's own paths are never looked up as PEM names (mod.rs:587-597).
// A PEM's `data` is never shown, only what it holds.
import { entriesByName } from '../listeners/listener-info'
import { t } from '../../i18n'
import type { EntryRow, HubDirs } from '../../types/hub'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])

/** Every certificate source shoes reads, by name, from every source (a disabled panel row isn't rendered). */
export const certificateSources = (rows: EntryRow[]) => entriesByName(rows, 'certificate_source')
/** Every PEM entry's name, from every source. */
export const pemNames = (rows: EntryRow[]) => [...entriesByName(rows, 'pem').keys()]

/** Whether a path is absolute (POSIX, as on the hub's machine). */
const absolute = (p: string) => p.startsWith('/')

/** Where shoes reads a path from: shoes runs in the config dir, so a relative path starts there (pem.rs:514-519). */
export function resolvedPath(path: string, dirs: HubDirs | null): string | null {
  if (!path || absolute(path) || !dirs) return null
  const rel = path.replace(/^(\.\/)+/, '')
  return `${dirs.config.replace(/\/+$/, '')}/${rel}`
}

/** What a PEM's text holds, without showing it: `1 certificate`, `a private key`. */
export function pemContents(data: string): string {
  const certs = (data.match(/-----BEGIN CERTIFICATE-----/g) ?? []).length
  const key = /-----BEGIN ([A-Z0-9]+ )?PRIVATE KEY-----/.test(data)
  const parts: string[] = []
  if (certs) parts.push(t('certificates.pem.certs', { n: certs }, certs))
  if (key) parts.push(t('certificates.pem.key'))
  if (!parts.length) parts.push(t('certificates.pem.none'))
  return [t('certificates.pem.text'), ...parts].join(' · ')
}

/** A row in one line: a files source's paths, an ACME source's domains and challenge, a PEM's path or contents. */
export function summary(r: EntryRow, dirs: HubDirs | null): string {
  const e = r.entry
  if (!e) return ''
  if (r.kind === 'pem') {
    if (typeof e.data === 'string') return pemContents(e.data)
    const path = typeof e.path === 'string' ? e.path : ''
    const resolved = resolvedPath(path, dirs)
    return resolved ? t('certificates.summary.resolved', { path, resolved }) : path
  }
  if (e.type === 'acme') {
    const domains = asList(e.domains).filter((d) => typeof d === 'string' && d)
    const ch = isObj(e.challenge) ? e.challenge.type : undefined
    const challenge = ch === 'http01' ? 'HTTP-01' : ch === 'tls_alpn01' ? 'TLS-ALPN-01' : null
    return [domains.length ? domains.join(', ') : t('certificates.summary.noDomains'), ...(challenge ? [challenge] : [])].join(' · ')
  }
  return [e.cert, e.key].filter((p) => typeof p === 'string' && p).join(' · ')
}

/** Whether a PEM row is a file shoes reads: what Reload shoes is for. */
export const isPemFile = (r: EntryRow) => r.kind === 'pem' && typeof r.entry?.path === 'string' && r.entry.path !== ''

/** Whether `v` holds `certificate_source: name` anywhere. */
function namesSource(v: unknown, name: string, depth = 0): boolean {
  if (depth > 32) return false
  if (Array.isArray(v)) return v.some((x) => namesSource(x, name, depth + 1))
  if (!isObj(v)) return false
  if (v.certificate_source === name) return true
  return Object.values(v).some((x) => namesSource(x, name, depth + 1))
}

const PEM_KEYS = new Set(['cert', 'key', 'client_ca_certs', 'client_ca_cert'])

/** Whether `v` names the PEM `name` in a certificate, key or client CA field anywhere. */
function namesPem(v: unknown, name: string, depth = 0): boolean {
  if (depth > 32) return false
  if (Array.isArray(v)) return v.some((x) => namesPem(x, name, depth + 1))
  if (!isObj(v)) return false
  for (const [k, x] of Object.entries(v)) {
    if (PEM_KEYS.has(k) && asList(x).includes(name)) return true
    if (namesPem(x, name, depth + 1)) return true
  }
  return false
}

/** The rows of every source whose entry uses the certificate source or PEM `name` (never a certificate entry itself). */
export function usedBy(rows: EntryRow[], kind: 'certificate_source' | 'pem', name: string): EntryRow[] {
  return rows.filter((r) => {
    if (!r.entry || r.kind === 'certificate_source' || r.kind === 'pem') return false
    return kind === 'certificate_source' ? r.kind === 'server' && namesSource(r.entry, name) : namesPem(r.entry, name)
  })
}
