// WebSocket early data (specs/28-shoes-0.3.7.md, B6): validate_early_data in
// src/websocket/early_data.rs:76-170 at v0.3.7, which shoes runs on every server target
// (validate.rs:2198-2206) and every client (validate.rs:1847-1855). `max_early_data` 0 (the
// default) turns it off, and then nothing else is checked. With a header name the data rides in
// that header; without one it rides at the end of the path ("path mode").
import type { FieldProblem } from './rules'

type Obj = Record<string, unknown>

const MAX_LINE = 4096
const MAX_HTTP = 32768
const MAX_HTTP_LINES = 40
const REQUEST_LINE_OVERHEAD = 'GET '.length + ' HTTP/1.1'.length
const HANDSHAKE_BYTE_ALLOWANCE = 256
const HANDSHAKE_LINE_ALLOWANCE = 7
/** The headers the WebSocket handshake writes itself (is_handshake_header). */
const HANDSHAKE_HEADERS = new Set([
  'connection', 'upgrade', 'content-length', 'transfer-encoding', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-accept', 'sec-websocket-extensions',
])
/** An HTTP header name (RFC 9110 token), as http::HeaderName::from_bytes takes it. */
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
/** An HTTP header value as http::HeaderValue::from_str takes it: no control characters but tab, no DEL. */
const BAD_VALUE = /[\x00-\x08\x0a-\x1f\x7f]/

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const join = (...parts: string[]) => parts.filter((p) => p !== '').join('.')
const msg = (key: string) => `forms.problem.earlyData.${key}`
const bytes = (s: string) => new TextEncoder().encode(s).length

/** How long `max` bytes are in unpadded base64url (encoded_len). */
export const encodedLength = (max: number) => Math.floor((max * 4 + 2) / 3)

/** The largest `max_early_data` that fits one HTTP line, for this path and header (the help's ceiling). */
export function earlyDataCeiling(path: string, header: string | null): number {
  const request = bytes(path) + REQUEST_LINE_OVERHEAD
  const carrier = header ? bytes(header) + 2 : request
  let max = Math.floor(((MAX_LINE - 1) * 3) / 4) + 1
  while (max > 0 && (encodedLength(max) >= MAX_LINE || carrier >= MAX_LINE - encodedLength(max))) max--
  return max
}

/**
 * The checks for one WebSocket server target or client `o` at `base`. `server`: a target, which
 * needs `matching_path` for path mode; a client needs a `Host` among its headers and may not set
 * the handshake's own headers.
 */
export function earlyDataRules(o: Obj, base: string, server: boolean, out: FieldProblem[]) {
  const max = typeof o.max_early_data === 'number' ? o.max_early_data : 0
  const rawHeader = typeof o.early_data_header_name === 'string' ? o.early_data_header_name : ''
  const header = rawHeader === '' ? null : rawHeader.toLowerCase()
  const at = (k: string) => join(base, k)
  if (max <= 0) {
    if (header) out.push({ path: at('early_data_header_name'), messageKey: msg('headerNeedsMax') })
    return
  }
  const pathValue = typeof o.matching_path === 'string' ? o.matching_path : null
  const pathMode = header === null
  if (server && pathValue === null && pathMode) {
    out.push({ path: at('matching_path'), messageKey: msg('pathModeNeedsPath') })
    return
  }
  const path = pathValue ?? '/'
  if (!path.startsWith('/') || !/^[\x21-\x7e]*$/.test(path) || path.includes('#')) {
    out.push({ path: at('matching_path'), messageKey: msg('path') })
    return
  }
  if (pathMode && path.includes('?')) {
    out.push({ path: at('matching_path'), messageKey: msg('pathQuery') })
    return
  }
  if (header !== null && (!TOKEN.test(header) || header === 'host' || HANDSHAKE_HEADERS.has(header))) {
    out.push({ path: at('early_data_header_name'), messageKey: msg(TOKEN.test(header) ? 'headerReserved' : 'headerName') })
    return
  }
  const encoded = encodedLength(max)
  const request = bytes(path) + REQUEST_LINE_OVERHEAD
  const carrier = header ? bytes(header) + 2 : request
  if (encoded >= MAX_LINE || carrier >= MAX_LINE - encoded || request >= MAX_LINE) {
    out.push({ path: at('max_early_data'), messageKey: msg('tooLarge'), params: { max: earlyDataCeiling(path, header) } })
    return
  }
  const headers = isObj(o.matching_headers) ? Object.entries(o.matching_headers) : []
  const names = new Set<string>()
  let total = request + encoded + (header ? bytes(header) + 4 : 0) + HANDSHAKE_BYTE_ALLOWANCE
  let host = false
  const headersPath = at('matching_headers')
  for (const [rawName, value] of headers) {
    const name = rawName.toLowerCase()
    const v = typeof value === 'string' ? value : String(value)
    if (!TOKEN.test(name) || BAD_VALUE.test(v)) {
      out.push({ path: headersPath, messageKey: msg('headerInvalid'), params: { name: rawName } })
      return
    }
    if (names.has(name) || header === name) {
      out.push({ path: header === name ? at('early_data_header_name') : headersPath, messageKey: msg('headerConflict'), params: { name: rawName } })
      return
    }
    names.add(name)
    if (!server && HANDSHAKE_HEADERS.has(name)) {
      out.push({ path: headersPath, messageKey: msg('handshakeHeader'), params: { name: rawName } })
      return
    }
    if (name === 'host') {
      const authority = v.trim()
      if (authority === '' || authority.includes('@') || authority.startsWith(':') || /[\s/?#]/.test(authority)) {
        out.push({ path: headersPath, messageKey: msg('host') })
        return
      }
      host = true
    }
    if (bytes(name) + bytes(v) + 2 >= MAX_LINE) {
      out.push({ path: headersPath, messageKey: msg('headersTooLarge') })
      return
    }
    total += bytes(name) + bytes(v) + 4
  }
  if (total > MAX_HTTP || names.size + HANDSHAKE_LINE_ALLOWANCE >= MAX_HTTP_LINES) {
    out.push({ path: headersPath, messageKey: msg('headersTooLarge') })
    return
  }
  if (!server && !host) out.push({ path: headersPath, messageKey: msg('clientHost') })
}
