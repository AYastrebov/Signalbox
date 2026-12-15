// What a certificate's dates and last renewal come to, in words (spec 36).
import { t } from '../../i18n'
import type { Certificate } from '../../types/hub'
import { formatDateTime, formatDay } from '../../utils/format'

const DAY = 86_400

/** Whole days until `end` (Unix seconds); 0 in its last day. */
export const daysUntil = (end: number, now = Date.now()) => Math.max(0, Math.floor((end - now / 1000) / DAY))

export interface Validity {
  tone: 'ok' | 'warning' | 'danger'
  text: string
  /** Names and issuer, when the row doesn't say them. */
  about: string
  /** Why the last renewal failed, in shoes' words, and when. */
  failure: { text: string; reason: string } | null
  /** When shoes renews it, or tries again. */
  next: string
}

const TONES: Record<Certificate['state'], Validity['tone']> = {
  ok: 'ok',
  waiting: 'warning',
  soon: 'warning',
  not_yet: 'warning',
  expired: 'danger',
  missing: 'danger',
  unreadable: 'danger',
  invalid: 'danger',
}

const textKey = (state: Certificate['state']) => (state === 'not_yet' ? 'notYet' : state)

/** The most names said in full. */
const NAMES = 3

function names(c: Certificate): string {
  const said = c.names.slice(0, NAMES).join(', ')
  const more = c.names.length - NAMES
  return more > 0 ? t('certificates.validity.more', { names: said, n: more }) : said
}

export function validity(c: Certificate, now = Date.now()): Validity {
  const end = c.not_after
  const day = formatDay((c.state === 'not_yet' ? c.not_before : end) ?? 0)
  let text = t(`certificates.validity.${textKey(c.state)}`, { day })
  if (c.state === 'soon' && end !== null) {
    const n = daysUntil(end, now)
    text = n ? t('certificates.validity.soon', { day, n }, n) : t('certificates.validity.today', { day })
  }
  const issuer = c.self_signed ? t('certificates.validity.selfSigned') : c.issuer && t('certificates.validity.issuer', { issuer: c.issuer })
  // An ACME row lists its domains already.
  const about = [c.kind === 'acme' ? '' : names(c), issuer].filter(Boolean).join(' · ')
  const failure = c.failure && {
    text: t(c.kind === 'acme' ? 'certificates.validity.failed' : 'certificates.validity.unread', { at: formatDateTime(new Date(c.failure.at * 1000)) }),
    reason: c.failure.reason,
  }
  const retry = c.retry_at !== null && c.retry_at * 1000 > now && (c.failure !== null || c.state !== 'ok')
  let next = ''
  if (retry) next = t('certificates.validity.retry', { at: formatDateTime(new Date(c.retry_at! * 1000)) })
  else if (c.renews_at !== null && c.renews_at * 1000 > now) next = t('certificates.validity.renews', { day: formatDay(c.renews_at) })
  return { tone: TONES[c.state], text, about, failure, next }
}

/** The same for a choice in a list: until when, or what is wrong. */
export function validityShort(c: Certificate): string {
  const day = formatDay((c.state === 'not_yet' ? c.not_before : c.not_after) ?? 0)
  return t(`certificates.validity.short.${textKey(c.state)}`, { day })
}
