import { t } from '../i18n'

/**
 * "Test connection" for a controller URL and secret as typed in a form,
 * before they are saved. Every outcome becomes a sentence the operator can
 * act on (spec 16 §1).
 */
export interface ConnectionTestResult {
  ok: boolean
  message: string
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/** Long enough for a slow VPS, short enough that a dropped SYN doesn't hang the form. */
export const TEST_TIMEOUT_MS = 8000

// Messages are functions, not constants: each call reads the active locale,
// so the text matches the language at the moment it's shown.
export function wrongSecretMessage(): string {
  return t('errors.connection.wrongSecret')
}

export function notShoesMessage(): string {
  return t('errors.connection.notShoes')
}

export function mixedContentMessage(): string {
  return t('errors.connection.mixedContent')
}

export function originRefusedMessage(origin: string): string {
  return t('errors.connection.originRefused', { origin })
}

export function unreachableMessage(origin: string): string {
  return t('errors.connection.unreachable', { origin })
}

function parseJson(text: string): { message?: unknown; version?: unknown } | null {
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' ? v : null
  } catch {
    return null
  }
}

/** Map a controller's status and (already read) body to a result. */
export function classifyResult(status: number, body: { message?: unknown; version?: unknown } | null, origin: string): ConnectionTestResult {
  if (status === 401) return { ok: false, message: wrongSecretMessage() }
  // shoes' origin rejection carries no Access-Control-Allow-Origin, so a
  // browser usually sees it as a network error instead. Same-origin setups
  // and reverse proxies can still surface the 403 itself.
  if (status === 403) return { ok: false, message: originRefusedMessage(origin) }
  if (status === 404) return { ok: false, message: notShoesMessage() }
  if (status < 200 || status >= 300) {
    const message =
      typeof body?.message === 'string'
        ? t('errors.connection.httpStatusDetail', { status, detail: body.message })
        : t('errors.connection.httpStatus', { status })
    return { ok: false, message }
  }
  if (typeof body?.version !== 'string') return { ok: false, message: notShoesMessage() }
  return { ok: true, message: t('errors.connection.connected', { version: body.version }) }
}

/**
 * Map a controller's HTTP response to a result. Shared by the form test and
 * the stream auth probe, so both describe a 401/403 the same way.
 */
export async function classifyResponse(res: Response, origin: string): Promise<ConnectionTestResult> {
  return classifyResult(res.status, parseJson(await res.text().catch(() => '')), origin)
}

/** Map a failed fetch (no HTTP response at all) to a result. */
export function classifyFetchError(e: unknown, target: URL, page: Location | URL): ConnectionTestResult {
  const origin = page.origin
  if (e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
    return { ok: false, message: t('errors.connection.timeout', { n: TEST_TIMEOUT_MS / 1000, unreachable: unreachableMessage(origin) }) }
  }
  if (page.protocol === 'https:' && target.protocol === 'http:') {
    return { ok: false, message: mixedContentMessage() }
  }
  return { ok: false, message: unreachableMessage(origin) }
}

/**
 * GET /version against `url` with `secret`. Never touches the server store,
 * so it works before the entry is saved.
 */
export async function testControllerConnection(
  url: string,
  secret: string,
  fetchImpl: Fetch = (input, init) => fetch(input, init),
  page: Location | URL = window.location,
): Promise<ConnectionTestResult> {
  let target: URL
  try {
    target = new URL(url.trim() || page.origin, page.origin)
  } catch {
    return { ok: false, message: t('errors.connection.invalidUrl') }
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return { ok: false, message: t('errors.connection.badScheme') }
  }
  const base = target.toString().replace(/\/+$/, '')

  let status: number
  let text: string
  try {
    const res = await fetchImpl(`${base}/version`, {
      headers: secret ? { Authorization: `Bearer ${secret}` } : {},
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
    })
    status = res.status
    // Read the body under the same timeout: fetch resolves on headers, and a
    // server that stalls after them is a timeout, not "not a shoes controller".
    text = await res.text()
  } catch (e) {
    return classifyFetchError(e, target, page)
  }
  return classifyResult(status, parseJson(text), page.origin)
}
