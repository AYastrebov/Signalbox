// AmneziaWG and Phobos on a WireGuard listener or exit (specs/32-amneziawg.md, stage 1): the
// checks shoes makes, and warnings for what it accepts and shouldn't be used. Facts are from
// shoes panel-0.3.8-1 (config/types/wireguard_obfuscation.rs) and the gotatun it builds on
// (amnezia/config.rs, amnezia/cps.rs, phobos/codec.rs).
import type { FieldProblem } from './rules'

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const present = (v: unknown) => v !== undefined && v !== null
const msg = (key: string) => `forms.problem.amnezia.${key}`

const U32_MAX = 0xffffffff
export const PREFIXES = ['s1', 's2', 's3', 's4'] as const
export const HEADERS = ['h1', 'h2', 'h3', 'h4'] as const
export const SIGNATURES = ['i1', 'i2', 'i3', 'i4', 'i5'] as const
const RANGES = ['content_padding_addition', 'rekey_after_time', 'rekey_timeout', 'reject_after_time', 'keepalive_timeout', 'max_handshake_attempts'] as const

/**
 * The values both ends must have alike (docs/amnezia.md of the gotatun fork): a change to one on
 * a listener needs a new config on every client. The junk packets, the timers, content padding
 * and cookies are each end's own.
 */
export const SHARED_KEYS: readonly string[] = [...PREFIXES, ...HEADERS, ...SIGNATURES, 'header_protection_key', 'random_trailers']

/** The smallest prefix header protection works with (HEADER_PROTECTION_MIN_PADDING). */
const MIN_PREFIX = 12
/** Plain WireGuard's message types, a header's value when unset. */
const DEFAULT_HEADER = { h1: 1, h2: 2, h3: 3, h4: 4 } as const

/** `5` or `"5-10"`, as both of gotatun's range parsers read it; null for anything else. */
export function parseRange(v: unknown): [number, number] | null {
  const text = typeof v === 'number' ? String(v) : typeof v === 'string' ? v : ''
  const m = /^\s*\+?(\d+)\s*(?:-\s*\+?(\d+)\s*)?$/.exec(text)
  if (!m) return null
  const lo = Number(m[1])
  const hi = m[2] === undefined ? lo : Number(m[2])
  return lo <= hi && hi <= U32_MAX ? [lo, hi] : null
}

const num = (v: unknown) => (typeof v === 'number' ? v : 0)

/** Whether a header protection key is set and turns protection on: all zeros is off, as in amneziawg-go. */
function protectsHeaders(v: unknown): boolean {
  return typeof v === 'string' && v !== '' && !/^0{64}$/.test(v) && !/^A{43}=$/.test(v)
}

/** A header protection key shoes takes: 64 hex characters, or base64 of 32 bytes. */
const headerKeyValid = (v: string) => /^[0-9a-fA-F]{64}$/.test(v) || /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(v)

/**
 * A signature packet's chain of tags (CpsChain::parse): text outside `<…>` is ignored, and so
 * are a tag's further arguments. Returns the first tag shoes refuses, or null.
 */
export function badSignatureTag(chain: string): string | null {
  let rest = chain
  for (let start = rest.indexOf('<'); start >= 0; start = rest.indexOf('<')) {
    const end = rest.indexOf('>', start)
    if (end < 0) return rest.slice(start)
    const tag = rest.slice(start, end + 1)
    const [name, arg = ''] = tag.slice(1, -1).trim().split(/\s+/)
    const ok =
      name === 'b'
        ? /^(0x)?([0-9a-fA-F]{2})+$/.test(arg)
        : ['r', 'rc', 'rd', 'dz'].includes(name)
          ? /^\+?\d+$/.test(arg) && Number(arg) <= 65535
          : ['t', 'd', 'ds'].includes(name)
    if (!ok) return tag
    rest = rest.slice(end + 1)
  }
  return null
}

/**
 * Whether the block asks for nothing beyond plain WireGuard (AmneziaSettings::is_plain): shoes
 * then treats it as absent.
 */
export function isPlain(block: Obj): boolean {
  return Object.entries(block).every(([k, v]) => {
    if (!present(v) || v === 0 || v === false) return true
    if (k in DEFAULT_HEADER) {
      const r = parseRange(v)
      const d = DEFAULT_HEADER[k as keyof typeof DEFAULT_HEADER]
      return !!r && r[0] === d && r[1] === d
    }
    if ((SIGNATURES as readonly string[]).includes(k)) return typeof v === 'string' && !v.includes('<')
    if (k === 'header_protection_key') return !protectsHeaders(v)
    if ((RANGES as readonly string[]).includes(k)) return parseRange(v)?.[1] === 0
    return false
  })
}

/** What shoes refuses in an `amnezia` block at `base` (AmneziaConfig::validate and the parsers before it). */
export function amneziaRules(block: unknown, base: string): FieldProblem[] {
  const out: FieldProblem[] = []
  if (!isObj(block)) return out
  const at = (k: string) => `${base}.${k}`

  if (num(block.jc) > 0 && num(block.jmin) > num(block.jmax)) out.push({ path: at('jmax'), messageKey: msg('junkSizes'), params: { min: num(block.jmin) } })

  for (const k of [...HEADERS, ...RANGES]) {
    if (present(block[k]) && !parseRange(block[k])) out.push({ path: at(k), messageKey: msg('range') })
  }
  // An unset header keeps WireGuard's own type, which another header's range may cover.
  const headers = HEADERS.map((k) => ({ k, range: present(block[k]) ? parseRange(block[k]) : ([DEFAULT_HEADER[k], DEFAULT_HEADER[k]] as [number, number]) }))
  headers.forEach((b, i) => {
    const a = headers.slice(0, i).find((h) => h.range && b.range && h.range[0] <= b.range[1] && b.range[0] <= h.range[1])
    if (!a) return
    // Flag the one the operator wrote.
    const [own, other] = present(block[b.k]) ? [b.k, a.k] : [a.k, b.k]
    out.push({ path: at(own), messageKey: msg('headersOverlap'), params: { other: other.toUpperCase() } })
  })

  for (const k of SIGNATURES) {
    const v = block[k]
    const tag = typeof v === 'string' ? badSignatureTag(v) : null
    if (tag !== null) out.push({ path: at(k), messageKey: msg('signature'), params: { tag } })
  }

  const key = block.header_protection_key
  if (typeof key === 'string' && !headerKeyValid(key)) out.push({ path: at('header_protection_key'), messageKey: msg('headerKey') })
  else if (protectsHeaders(key)) {
    for (const k of PREFIXES) if (num(block[k]) < MIN_PREFIX) out.push({ path: at(k), messageKey: msg('prefixTooShort'), params: { min: MIN_PREFIX } })
  }
  return out
}

/** A Phobos client's block (PhobosConfig, phobos/codec.rs), and shoes' refusal of it beside `amnezia`. */
export function phobosRules(protocol: Obj, base: string): FieldProblem[] {
  const out: FieldProblem[] = []
  const p = protocol.phobos
  if (!isObj(p)) return out
  const at = (k: string) => `${base}.phobos.${k}`
  if (typeof p.key === 'string') {
    const bytes = new TextEncoder().encode(p.key).length
    if (bytes < 1 || bytes > 255) out.push({ path: at('key'), messageKey: msg('phobosKey') })
  }
  const max: Array<[string, number]> = [['max_dummy', 1024], ['obfuscate_bytes', 0x7fffffff], ['media_pt', 127], ['media_clock', 1000]]
  for (const [k, limit] of max) if (num(p[k]) > limit) out.push({ path: at(k), messageKey: msg('atMost'), params: { max: limit } })
  if (isObj(protocol.amnezia) && !isPlain(protocol.amnezia)) out.push({ path: `${base}.phobos`, messageKey: msg('withPhobos') })
  return out
}

/** The AmneziaWG version the block's values belong to; null when it is plain WireGuard. */
export function amneziaVersion(block: Obj): '2.0' | '3.0' | '3.1' | null {
  if (isPlain(block)) return null
  if (block.random_trailers === true || block.disable_cookies === true) return '3.1'
  const v3 = ['header_protection_key', ...RANGES].some((k) => !isPlain({ [k]: block[k] }))
  return v3 ? '3.0' : '2.0'
}

/**
 * What shoes accepts in an `amnezia` block and the operator shouldn't keep: the tunnel still
 * connects, and is slow or isn't obfuscated. Returns i18n keys.
 */
export function amneziaWarnings(block: Obj, server: boolean): string[] {
  const warn = (key: string) => `forms.amnezia.warn.${key}`
  if (isPlain(block)) return [warn(server ? 'plain' : 'plainClient')]
  const out: string[] = []
  if (block.random_trailers === true) {
    // With trailers the receiver tells the packet types apart by the header ranges alone, so wide
    // ranges misread packets when the prefixes differ: about 3.5%, and uploads collapse.
    const wide = HEADERS.some((k) => {
      const r = parseRange(block[k])
      return !!r && r[1] > r[0]
    })
    if (wide && PREFIXES.some((k) => num(block[k]) !== num(block.s1))) out.push(warn('trailersPrefixes'))
    const padding = block.content_padding_addition
    if (present(padding) && parseRange(padding)?.[1] !== 0) out.push(warn('trailersPadding'))
  }
  return out
}
