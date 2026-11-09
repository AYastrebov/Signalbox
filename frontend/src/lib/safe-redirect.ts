const PROBE_ORIGIN = 'http://panel.invalid'

/**
 * The `redirect` query a sign-in page was sent with, when it's safe to follow:
 * a path inside this app (`/settings?tab=account`). Anything else, a
 * protocol-relative `//evil`, `/\evil` (which browsers read as `//evil`), an
 * absolute URL, `javascript:` or a non-string, gives `fallback`.
 */
export function safeRedirect(redirect: unknown, fallback = '/'): string {
  if (typeof redirect !== 'string') return fallback
  if (!redirect.startsWith('/') || redirect.startsWith('//')) return fallback
  // Browsers treat a backslash as a slash and drop tabs and newlines in URLs.
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(redirect)) return fallback
  try {
    if (new URL(redirect, PROBE_ORIGIN).origin !== PROBE_ORIGIN) return fallback
  } catch {
    return fallback
  }
  return redirect
}
