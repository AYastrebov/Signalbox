import type { Certificate, CertificateSummary, EntryRow } from '../types/hub'

// `GET certificates` of the mock hub (spec 36; sidecar/src/certificates.rs). Nothing is read: a
// word in a source's name, or in the path a listener names, says what state its certificate is
// in: `soon`, `expired`, `not-yet`, `waiting`, `missing`, `unreadable`, `invalid`, and `failing`
// for one whose renewals fail. Anything else is fine.

type Obj = Record<string, any>
const DAY = 86_400
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const isPath = (s: string) => !s.trimStart().startsWith('-----BEGIN') && (/[/\\]/.test(s) || /\.(pem|crt|key)$/.test(s))

/** Every object in a listener that names a certificate, a client's in its rules left out. */
function identities(v: unknown, out: Obj[] = []): Obj[] {
  if (Array.isArray(v)) v.forEach((x) => identities(x, out))
  else if (isObj(v)) {
    if (v.certificate_source || v.cert) out.push(v)
    for (const [k, x] of Object.entries(v)) if (!['rules', 'override_rules'].includes(k)) identities(x, out)
  }
  return out
}

const entryOf = (r: EntryRow, name: string | null) => ({ source: r.source, id: r.id ?? null, index: r.index, name })

function made(kind: Certificate['kind'], word: string, names: string[], now: number): Certificate {
  const acme = kind === 'acme'
  const state = (['soon', 'expired', 'not-yet', 'waiting', 'missing', 'unreadable', 'invalid'] as const).find((s) => word.includes(s))
  const left = { soon: 6, expired: -3, 'not-yet': 92 }[state as string] ?? (word.includes('failing') ? 20 : 71)
  const dated = !state || ['soon', 'expired', 'not-yet'].includes(state)
  const not_after = dated ? now + left * DAY + 3600 : null
  const failing = word.includes('failing') || (acme && state === 'soon')
  return {
    kind,
    state: (state?.replace('-', '_') ?? 'ok') as Certificate['state'],
    entry: null,
    path: null,
    names,
    issuer: dated ? "Let's Encrypt R11" : null,
    self_signed: false,
    not_before: not_after && not_after - 90 * DAY,
    not_after,
    renews_at: acme && not_after ? not_after - 30 * DAY : null,
    failure: failing
      ? { at: now - 1200, reason: acme ? 'CA rejected request: rateLimited (status Some(429))' : 'invalid or mismatched certificate/private key' }
      : null,
    retry_at: acme && failing ? now + 3600 : null,
    listeners: [],
  }
}

export function mockCertificates(rows: EntryRow[], now = Math.floor(Date.now() / 1000)): Certificate[] {
  const on = rows.filter((r) => r.enabled !== false && r.entry)
  const out: Certificate[] = []
  const by = new Map<string, Certificate>()
  const add = (key: string, c: Certificate) => {
    by.set(key, c)
    out.push(c)
    return c
  }
  for (const r of on.filter((r) => r.kind === 'certificate_source')) {
    const e = r.entry as Obj
    const name = String(e.certificate_source)
    const c = add(`source:${name}`, made(e.type === 'acme' ? 'acme' : 'files', name, e.domains ?? ['proxy.example.com'], now))
    c.entry = entryOf(r, name)
    if (typeof e.cert === 'string') c.path = e.cert
  }
  for (const r of on.filter((r) => r.kind === 'server')) {
    const listener = entryOf(r, r.name ?? null)
    for (const at of identities(r.entry)) {
      const cert = String(at.cert ?? '')
      const pem = on.find((p) => p.kind === 'pem' && p.entry?.pem === cert)
      const key = at.certificate_source ? `source:${at.certificate_source}` : pem ? `pem:${cert}` : cert
      let c = by.get(key)
      if (!c) {
        if (at.certificate_source) continue
        const kind = pem ? 'pem' : isPath(cert) ? 'path' : 'inline'
        c = add(key, made(kind, kind === 'inline' ? '' : cert, ['proxy.example.com'], now))
        if (pem) c.entry = entryOf(pem, cert)
        if (kind === 'path') c.path = cert
      }
      if (!c.listeners.some((l) => l.source === listener.source && l.index === listener.index)) c.listeners.push(listener)
    }
  }
  return out
}

/**
 * The certificates in `after` outside their dates that the change from `before` is about
 * (certificates.rs `out_of_date`): it adds or changes their entry, or a listener that uses them.
 */
export function mockOutOfDate(before: EntryRow[], after: EntryRow[]): Certificate[] {
  const was = new Set(before.filter((r) => r.enabled !== false).map((r) => JSON.stringify(r.entry)))
  const isNew = (e: { source: EntryRow['source']; index: number } | null) => !!e && after.some((r) => r.source === e.source && r.index === e.index && !was.has(JSON.stringify(r.entry)))
  return mockCertificates(after).filter((c) => (c.state === 'expired' || c.state === 'not_yet') && [c.entry, ...c.listeners].some(isNew))
}

export function mockCertificateSummary(list: Certificate[]): CertificateSummary {
  const bad = list.filter((c) => c.state === 'expired' || c.state === 'soon')
  const rank = (c: Certificate) => (c.state === 'soon' ? 1 : 0)
  const worst = bad.sort((a, b) => rank(a) - rank(b) || (a.not_after ?? 0) - (b.not_after ?? 0))[0]
  return {
    expired: bad.filter((c) => c.state === 'expired').length,
    soon: bad.filter((c) => c.state === 'soon').length,
    worst: worst
      ? { name: worst.names[0] ?? worst.entry?.name ?? worst.path, kind: worst.kind, state: worst.state, not_after: worst.not_after, reason: worst.failure?.reason ?? null }
      : null,
  }
}
