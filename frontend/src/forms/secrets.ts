// Which values in an entry are secret, and the review diff's mask for them (specs/27-protocol-forms.md,
// "Stage 5", "Secrets are hidden in the diff"). One rule, by key name, so a secret is hidden
// wherever it sits: in a listener, an inline client, a chain hop, a users list or a target.
//
// A key is secret when the registry edits it with the `secret` widget (passwords, pre-shared
// keys) or with a `generate` widget whose generator makes a secret (private keys, the ML-DSA-65
// seed, the Shadowsocks 2022 password, user UUIDs, VLESS `decryption`). UUIDs count: a VLESS,
// VMess or TUIC `user_id`/`uuid` is what a client authenticates with. Beside the registry, the
// rule names a PEM entry's `data` (it may hold a private key), the controller `secret`, AmneziaWG's
// `header_protection_key`, Phobos's `key` (only under `phobos`: elsewhere `key` is a file), and any
// string holding a PEM private key (an inline `key`). A `url` is secret when it carries
// credentials or a query (a remote rule source's list URL often holds a token there). Public
// keys, short IDs and VLESS `encryption` (the client's public half) are not secret.
import { isMap, isScalar, isSeq, parseDocument, type Node } from 'yaml'
import type { GenerateKind } from '../types/hub'
import {
  ACME_CHALLENGE_FIELDS,
  CACHE_FIELDS,
  CERT_SOURCE_FIELDS,
  CLIENT_FIELDS,
  CLIENT_GROUP_FIELDS,
  CLIENT_PROTOCOLS,
  CLIENT_QUIC_SETTINGS_FIELDS,
  DNS_GROUP_FIELDS,
  DNS_SERVER_FIELDS,
  FAKE_IP_FIELDS,
  GLOBAL_LIMIT_FIELDS,
  LISTENER_FIELDS,
  PEM_FIELDS,
  QUIC_SETTINGS_FIELDS,
  REALITY_TARGET_FIELDS,
  RULE_FIELDS,
  RULE_GROUP_FIELDS,
  REMOTE_SOURCE_FIELDS,
  RULE_SOURCE_FIELDS,
  RULE_SOURCE_GROUP_FIELDS,
  SERVER_PROTOCOLS,
  SHADOWTLS_LOCAL_FIELDS,
  SHADOWTLS_REMOTE_FIELDS,
  SHADOWTLS_TARGET_FIELDS,
  TLS_TARGET_FIELDS,
  TUN_FIELDS,
  WG_PEER_FIELDS,
  WS_TARGET_FIELDS,
  type FieldSpec,
} from './registry'

type Obj = Record<string, unknown>
export type SecretPath = ReadonlyArray<string | number>

/** The generators whose output is a secret. `short-id` and the public-key ones are not. */
export const SECRET_GENERATORS: ReadonlySet<GenerateKind> = new Set<GenerateKind>([
  'reality-keypair',
  'reality-mldsa65-keypair',
  'wireguard-keypair',
  'ss2022-password',
  'uuid',
  'vless-encryption',
])

/** A list and the nested groups' lists under it (`users`, the Shadowsocks layer), at any depth. */
const withNested = (list: FieldSpec[]): FieldSpec[][] => [list, ...list.flatMap((f) => (f.fields ? withNested(f.fields) : []))]

/** Every field list in the registry: each protocol's sides and every nested list. */
export function registryFieldLists(): FieldSpec[][] {
  return topLevelLists().flatMap(withNested)
}

function topLevelLists(): FieldSpec[][] {
  return [
    ...[...SERVER_PROTOCOLS, ...CLIENT_PROTOCOLS].flatMap((p) => [p.fields.server, p.fields.client]),
    LISTENER_FIELDS, TLS_TARGET_FIELDS, REALITY_TARGET_FIELDS, QUIC_SETTINGS_FIELDS, SHADOWTLS_TARGET_FIELDS,
    SHADOWTLS_REMOTE_FIELDS, SHADOWTLS_LOCAL_FIELDS, WS_TARGET_FIELDS, WG_PEER_FIELDS, TUN_FIELDS,
    CLIENT_FIELDS, CLIENT_QUIC_SETTINGS_FIELDS, CLIENT_GROUP_FIELDS,
    RULE_GROUP_FIELDS, RULE_SOURCE_GROUP_FIELDS, RULE_FIELDS, RULE_SOURCE_FIELDS, REMOTE_SOURCE_FIELDS, DNS_GROUP_FIELDS, DNS_SERVER_FIELDS, FAKE_IP_FIELDS,
    CERT_SOURCE_FIELDS.files, CERT_SOURCE_FIELDS.acme, ACME_CHALLENGE_FIELDS, PEM_FIELDS, GLOBAL_LIMIT_FIELDS, CACHE_FIELDS,
  ]
}

/** Whether the registry treats a field as secret: the `secret` widget or a secret generator. */
export const isSecretField = (f: FieldSpec) =>
  f.widget === 'secret' || (f.widget === 'generate' && !!f.generate && SECRET_GENERATORS.has(f.generate))

/**
 * Secrets with no form field: the controller's bearer secret (`clash_api` entries) and
 * AmneziaWG's header protection key.
 */
const EXTRA_KEYS = ['secret', 'header_protection_key']

/** The keys whose values are secret wherever they sit, from the registry plus EXTRA_KEYS. */
export const SECRET_KEYS: ReadonlySet<string> = new Set([
  ...registryFieldLists().flatMap((list) => list.filter(isSecretField).map((f) => f.key)),
  ...EXTRA_KEYS,
])

const PRIVATE_PEM = /-----BEGIN ([A-Z0-9]+ )?PRIVATE KEY-----/

/** A URL with a user or password before the host, or a query: either may be a token. */
export const urlHoldsSecret = (value: string) => /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(value) || /\?./.test(value)

/**
 * Whether the value at `path` in `entry` is secret. `path` is relative to the entry
 * (`['protocol', 'users', 0, 'password']`); `value` is the scalar found there.
 */
export function isSecret(path: SecretPath, value: unknown, entry: unknown): boolean {
  if (value === null || value === undefined || value === '') return false
  const key = path[path.length - 1]
  if (typeof key === 'string' && SECRET_KEYS.has(key)) return true
  if (key === 'key' && path[path.length - 2] === 'phobos') return true
  if (key === 'url' && typeof value === 'string' && urlHoldsSecret(value)) return true
  // A PEM entry's text, which may hold a private key (PemForm, ViewYaml).
  if (path.length === 1 && key === 'data' && typeof entry === 'object' && entry !== null && 'pem' in entry) return true
  // An inline private key, under `key` or anywhere else.
  return typeof value === 'string' && PRIVATE_PEM.test(value)
}

interface Found {
  start: number
  end: number
  value: string
}

/** The secret scalars in YAML text: each one's source range and its value, for comparing. */
function findSecrets(text: string): Found[] | null {
  const doc = parseDocument(text, { uniqueKeys: false })
  if (doc.errors.length) return null
  const out: Found[] = []
  const walk = (node: unknown, path: Array<string | number>, entry: unknown) => {
    if (isMap(node)) {
      for (const pair of node.items) {
        const k = isScalar(pair.key) ? String(pair.key.value) : String(pair.key)
        walk(pair.value, [...path, k], entry)
      }
    } else if (isSeq(node)) {
      node.items.forEach((item, i) => walk(item, [...path, i], entry))
    } else if (isScalar(node) && node.range && isSecret(path, node.value, entry)) {
      out.push({ start: node.range[0], end: node.range[1], value: JSON.stringify(node.value) })
    }
  }
  const top = doc.contents as Node | null
  // shoes' file is a list of entries; anything else is walked as one entry.
  if (isSeq(top)) for (const item of top.items) walk(item, [], (item as Node).toJSON?.() as Obj)
  else walk(top, [], top?.toJSON?.())
  return out
}

const SECRET_LINE = /^(\s*(?:- )*)([A-Za-z0-9_]+)(\s*:\s+)(\S.*)$/

/**
 * Text the parser refuses: a line-based fallback that hides the value of every secret key, a
 * block scalar's lines with it, a `phobos` block's `key` (or the whole of it on one line), and
 * every line from a PEM private key's BEGIN to its END.
 */
function maskLines(text: string, token: (value: string) => string): string {
  const lines = text.split('\n')
  const out: string[] = []
  let blockIndent = -1
  let phobosIndent = -1
  let inPem = false
  for (const line of lines) {
    const indent = line.length - line.trimStart().length
    if (blockIndent >= 0) {
      if (line.trim() === '' || indent > blockIndent) continue
      blockIndent = -1
    }
    if (inPem) {
      if (/-----END /.test(line)) inPem = false
      continue
    }
    if (PRIVATE_PEM.test(line)) {
      out.push(line.replace(/-----BEGIN.*$/, token(line)))
      inPem = !/-----END /.test(line)
      continue
    }
    const m = SECRET_LINE.exec(line)
    const url = m?.[2] === 'url' && urlHoldsSecret(m[4].replace(/^["']|["']$/g, ''))
    if (line.trim() !== '' && indent <= phobosIndent) phobosIndent = -1
    const phobosKey = m?.[2] === 'phobos' || (m?.[2] === 'key' && phobosIndent >= 0)
    if (/^\s*phobos\s*:/.test(line)) phobosIndent = indent
    if (m && (SECRET_KEYS.has(m[2]) || m[2] === 'data' || url || phobosKey)) {
      out.push(`${m[1]}${m[2]}${m[3]}${token(m[4])}`)
      // A block scalar's lines sit deeper than its key (`- ` counts as indentation).
      if (/^[|>]/.test(m[4])) blockIndent = m[1].length
      continue
    }
    out.push(line)
  }
  return out.join('\n')
}

/** One side's text with each secret replaced by its token. A block scalar's trailing line break stays. */
function replace(text: string, found: Found[], token: (value: string) => string): string {
  let out = ''
  let at = 0
  for (const f of found) {
    const raw = text.slice(f.start, f.end)
    const tail = /\n*$/.exec(raw)![0]
    out += text.slice(at, f.start) + token(f.value) + tail
    at = f.end
  }
  return out + text.slice(at)
}

export interface Masked {
  base: string
  next: string
  /** How many secret values were hidden, on both sides. */
  hidden: number
}

/**
 * Both sides of a review diff with every secret hidden. Each distinct value gets one number,
 * shared by both sides (`label(n)`, such as "[hidden 1]"), so an unchanged secret's line is the
 * same on both sides and a changed one differs, while neither value is shown. A secret's
 * line stays where it was; a multi-line value (a PEM) folds to one line.
 */
export function maskSecrets(base: string, next: string, label: (n: number) => string): Masked {
  const numbers = new Map<string, number>()
  let hidden = 0
  const token = (value: string) => {
    hidden++
    let n = numbers.get(value)
    if (n === undefined) numbers.set(value, (n = numbers.size + 1))
    return label(n)
  }
  const one = (text: string) => {
    const found = findSecrets(text)
    return found ? replace(text, found, token) : maskLines(text, token)
  }
  return { base: one(base), next: one(next), hidden }
}
