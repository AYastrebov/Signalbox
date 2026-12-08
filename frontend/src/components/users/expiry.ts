// A user's expiry is a moment (unix seconds); the panel shows it as the last day of access, in the
// browser's time zone.

const lastDay = (expiresAt: number) => new Date((expiresAt - 1) * 1000)

/** The last day of access, for a date input. */
export function toDateInput(expiresAt: number | null): string {
  if (expiresAt === null) return ''
  const d = lastDay(expiresAt)
  return [String(d.getFullYear()).padStart(4, '0'), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
}

/** The end of the day a date input names; null for none. */
export function fromDateInput(value: string): number | null {
  const m = /^(\d{4,})-(\d\d)-(\d\d)$/.exec(value)
  return m ? Math.floor(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1).getTime() / 1000) : null
}

/** The last day of access, as text. */
export function expiryDay(expiresAt: number, locale: string): string {
  return lastDay(expiresAt).toLocaleDateString(locale, { dateStyle: 'medium' })
}
