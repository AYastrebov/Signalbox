// How an apply's answer reads: the review dialog's outcome step and the entries pages' apply
// status (EntryApplyStatus) say it in the same words, which are the Config page's.
import { t } from '../i18n'
import type { ApplyResponse } from './hub-apply'

export type OutcomeKey = 'stale' | 'unconfirmed' | 'rejected' | 'failedRestored' | 'checkFailed' | 'unchanged' | 'applied' | 'other'

/** Which sentence a finished request gets. */
export function outcomeKey(o: ApplyResponse): OutcomeKey {
  if (o.status === 412) return 'stale'
  if (o.status === 202) return 'unconfirmed'
  switch (o.result?.outcome) {
    case 'rejected':
      return 'rejected'
    case 'failed_restored':
      return 'failedRestored'
    case 'check_failed':
      return 'checkFailed'
    case 'unchanged':
      return 'unchanged'
    case 'applied':
      return 'applied'
    default:
      return 'other'
  }
}

/** The outcomes that mean nothing new runs. */
export const FAILED_OUTCOMES: ReadonlySet<OutcomeKey> = new Set(['rejected', 'failedRestored', 'checkFailed', 'stale'])

/** shoes' own words, tidied so the fixed sentence after them reads on: trimmed, ended with a full stop, never empty. */
export function shoesMessage(o: ApplyResponse): string {
  const raw = (o.result?.shoes_message ?? '').trim()
  if (!raw) return t('config.outcome.noDetails')
  return /[.!?]$/.test(raw) ? raw : `${raw}.`
}

/** Why a change isn't running, when the hub answered that; null when it runs (or is unconfirmed). */
export function refusalText(o: ApplyResponse): string | null {
  if (o.status === 200 || o.status === 202) return null
  if (o.result || o.status === 412) return outcomeText(o)
  return o.problems?.length ? o.problems.map((p) => p.message).join(' ') : (o.message ?? t('config.outcome.noDetails'))
}

/** An apply's outcome sentence (not a reload's: the review dialog words those itself). */
export function outcomeText(o: ApplyResponse): string {
  switch (outcomeKey(o)) {
    case 'stale':
      // With no live revision there's no id to name; the hub's message says what happened.
      return o.live != null ? t('config.stale', { id: o.live }) : (o.message ?? t('config.stale', { id: '?' }))
    case 'unconfirmed':
      return t('config.outcome.unconfirmed')
    case 'rejected':
      return t('config.outcome.rejected', { message: shoesMessage(o) })
    case 'failedRestored':
      return t('config.outcome.failedRestored', { message: shoesMessage(o) })
    case 'checkFailed':
      return t('config.outcome.checkFailed')
    case 'unchanged':
      return t('config.outcome.unchanged')
    case 'applied':
      return t('config.outcome.applied', { id: o.result?.revision?.id ?? '' })
    case 'other':
      return o.message ?? ''
  }
}
