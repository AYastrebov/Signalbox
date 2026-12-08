// Reading a WireGuard or AmneziaWG `.conf` (specs/32-amneziawg.md, stage 4): a client's becomes
// an exit's server, and a server's becomes a listener whose clients keep the configs they have.
// The files are docker-amneziawg's, or any wg-quick or awg-quick one.
//
// A `.conf` holds private keys, so a problem names keys and line numbers and never quotes a value.
import { isPlain, parseRange } from './amnezia'
import { resolverRule, withGuard } from './guard'
import { AMNEZIAWG_LIMITS, freeName, freePort, type PortUse } from './presets'
import { cidr } from './wireguard'
import type { ImportedClient } from '../types/hub'

type Obj = Record<string, unknown>

/** A file's text and name; a pasted text has no name. */
export interface ConfFile {
  name: string
  text: string
}

/** A message by its i18n key. */
export interface Message {
  key: string
  params?: Record<string, string | number>
}

/** Why a file can't be imported. */
export class ConfError extends Error {
  readonly key: string
  readonly params: Record<string, string | number>
  /** The file, when several were given. */
  file: string
  constructor(key: string, params: Record<string, string | number> = {}, file = '') {
    super(key)
    this.key = key
    this.params = params
    this.file = file
  }
}

interface Value {
  key: string
  text: string
  line: number
}

interface Section {
  line: number
  values: Value[]
  /** Comments above a `[Peer]` or at its start, where tools write the client's name. */
  comments: string[]
}

export interface Conf {
  file: string
  iface: Section
  peers: Section[]
}

/** shoes' `amnezia` keys by their `.conf` names in lower case (sidecar/src/wireguard_conf.rs has the reverse). */
const AMNEZIA: Record<string, { key: string; kind: 'int' | 'range' | 'text' | 'bool' }> = {
  ...Object.fromEntries(['jc', 'jmin', 'jmax', 's1', 's2', 's3', 's4'].map((key) => [key, { key, kind: 'int' as const }])),
  ...Object.fromEntries(['h1', 'h2', 'h3', 'h4'].map((key) => [key, { key, kind: 'range' as const }])),
  ...Object.fromEntries(['i1', 'i2', 'i3', 'i4', 'i5'].map((key) => [key, { key, kind: 'text' as const }])),
  headerprotectionkey: { key: 'header_protection_key', kind: 'text' },
  contentpaddingaddition: { key: 'content_padding_addition', kind: 'range' },
  rekeyaftertime: { key: 'rekey_after_time', kind: 'range' },
  rekeytimeout: { key: 'rekey_timeout', kind: 'range' },
  rejectaftertime: { key: 'reject_after_time', kind: 'range' },
  keepalivetimeout: { key: 'keepalive_timeout', kind: 'range' },
  maxhandshakeattempts: { key: 'max_handshake_attempts', kind: 'range' },
  randomtrailers: { key: 'random_trailers', kind: 'bool' },
  disablecookies: { key: 'disable_cookies', kind: 'bool' },
}
/** AmneziaWG 1.5's packets, which 2.0 dropped and shoes doesn't speak. */
const V1_KEYS = ['j1', 'j2', 'j3', 'itime']

const KEY = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/
const MTU = [1280, 1420] as const
/** What wg-quick gives a tunnel on an ordinary link, and so what a server's clients may send. */
const USUAL_MTU = 1420
const RESOLVER = '1.1.1.1:53'

/** Reads a file. Throws a ConfError. */
export function parseConf(file: ConfFile): Conf {
  let iface: Section | null = null
  const peers: Section[] = []
  let at: Section | null = null
  // Comments since the last blank or other line: a name, if a [Peer] comes next.
  let above: string[] = []
  const fail = (key: string, params = {}): never => {
    throw new ConfError(key, params, file.name)
  }
  file.text
    .replace(/^﻿/, '')
    .split(/\r\n?|\n/)
    .forEach((raw, i) => {
      const line = i + 1
      const hash = raw.indexOf('#')
      const code = (hash < 0 ? raw : raw.slice(0, hash)).trim()
      if (!code) {
        if (hash < 0) above = []
        else if (at && at !== iface && !at.values.length) at.comments.push(raw.slice(hash))
        else above.push(raw.slice(hash))
        return
      }
      const header = /^\[\s*(\w+)\s*\]$/.exec(code)?.[1].toLowerCase()
      if (header === 'interface') {
        if (iface) fail('twoInterfaces', { line })
        at = iface = { line, values: [], comments: [] }
      } else if (header === 'peer') {
        at = { line, values: [], comments: above }
        peers.push(at)
      } else {
        // Anything before the first section isn't a .conf at all: a link, JSON, a picture.
        if (!at) fail('notConf')
        const eq = code.indexOf('=')
        if (header || eq < 1) fail('line', { line })
        // Signature packets and keys hold `=` too. An empty value is an unset key.
        const text = code.slice(eq + 1).trim()
        if (text) at!.values.push({ key: code.slice(0, eq).trim(), text, line })
      }
      above = []
    })
  if (!iface) fail('notConf')
  return { file: file.name, iface: iface!, peers }
}

/** The section's values of a key, with `,` lists split. */
function list(s: Section, key: string): string[] {
  return s.values.flatMap((v) => (v.key.toLowerCase() === key ? v.text.split(',').map((x) => x.trim()) : [])).filter(Boolean)
}
/** The last value of a key, which is the one wg takes. */
const last = (s: Section, key: string) => s.values.filter((v) => v.key.toLowerCase() === key).at(-1)

const bad = (c: Conf, v: Value) => new ConfError('value', { key: v.key, line: v.line }, c.file)

function int(c: Conf, v: Value | undefined, max: number): number | undefined {
  if (!v) return undefined
  if (!/^\d+$/.test(v.text) || Number(v.text) > max) throw bad(c, v)
  return Number(v.text)
}

function wgKey(c: Conf, v: Value | undefined, missing: ConfError): string {
  if (!v) throw missing
  if (!KEY.test(v.text)) throw bad(c, v)
  return v.text
}
const privateKey = (c: Conf) => wgKey(c, last(c.iface, 'privatekey'), new ConfError('noPrivateKey', {}, c.file))
const publicKey = (c: Conf, p: Section) => wgKey(c, last(p, 'publickey'), new ConfError('noPublicKey', { line: p.line }, c.file))

/** The `amnezia` block; undefined for plain WireGuard. */
function amnezia(c: Conf): Obj | undefined {
  const old = c.iface.values.filter((v) => V1_KEYS.includes(v.key.toLowerCase()))
  if (old.length) throw new ConfError('version1', { keys: [...new Set(old.map((v) => v.key))].join(', ') }, c.file)
  const block: Obj = {}
  for (const v of c.iface.values) {
    const spec = AMNEZIA[v.key.toLowerCase()]
    if (!spec) continue
    if (spec.kind === 'int') block[spec.key] = int(c, v, 65535)
    else if (spec.kind === 'text') block[spec.key] = v.text
    else if (spec.kind === 'bool') {
      const on = /^(on|true|yes|1)$/i.test(v.text)
      if (!on && !/^(off|false|no|0)$/i.test(v.text)) throw bad(c, v)
      if (on) block[spec.key] = true
    } else {
      const range = parseRange(v.text)
      if (!range) throw bad(c, v)
      block[spec.key] = range[0] === range[1] ? range[0] : `${range[0]}-${range[1]}`
    }
  }
  return isPlain(block) ? undefined : block
}

/** Seconds; AmneziaWG 3 also writes a range, and shoes has one number. */
function keepalive(c: Conf, p: Section): number | undefined {
  const v = last(p, 'persistentkeepalive')
  if (!v || /^off$/i.test(v.text)) return undefined
  const range = parseRange(v.text)
  if (!range || range[0] > 65535) throw bad(c, v)
  return range[0] || undefined
}

const isV6 = (a: string) => a.includes(':')
const bare = (a: string) => a.split('/')[0]
const withPrefix = (a: string) => (a.includes('/') ? a : `${a}/${isV6(a) ? 128 : 32}`)

/** The interface's addresses, one of each family, which is all shoes takes. */
function addresses(c: Conf): string[] {
  const all = list(c.iface, 'address').map(withPrefix)
  return [all.find((a) => !isV6(a)), all.find(isV6)].filter((a): a is string => !!a)
}

/** The MTU, when it is one shoes takes. */
function mtu(c: Conf): number | undefined {
  const n = int(c, last(c.iface, 'mtu'), 65535)
  return n !== undefined && n >= MTU[0] && n <= MTU[1] ? n : undefined
}

function peerKeys(c: Conf, p: Section): Obj {
  const psk = last(p, 'presharedkey')
  if (psk && !KEY.test(psk.text)) throw bad(c, psk)
  // All zeros is wg's way of saying none.
  const set = psk && !/^A{43}=$/.test(psk.text)
  return { public_key: publicKey(c, p), ...(set ? { pre_shared_key: psk.text } : {}) }
}

function peerTunnel(c: Conf, p: Section): Obj {
  const alive = keepalive(c, p)
  return { allowed_ips: list(p, 'allowedips').map(withPrefix), ...(alive ? { persistent_keepalive: alive } : {}) }
}

/**
 * Whose file it is. A client's has one server to connect to; a server's has clients, which have no
 * address of their own.
 */
export function confKind(c: Conf): 'client' | 'server' {
  const servers = c.peers.filter((p) => last(p, 'endpoint')).length
  if (!servers || servers < c.peers.length) {
    if (!c.peers.length && !last(c.iface, 'listenport')) throw new ConfError('noPeer', {}, c.file)
    return 'server'
  }
  if (servers > 1) throw new ConfError('severalServers', {}, c.file)
  return 'client'
}

/** The keys of a file that its entry says nothing about, as the file spells them. */
function leftOut(c: Conf, used: string[]): string[] {
  const known = new Set([...used, 'privatekey', 'publickey', 'presharedkey', 'allowedips', 'persistentkeepalive', 'address', ...Object.keys(AMNEZIA)])
  const out = [c.iface, ...c.peers].flatMap((s) => s.values).flatMap((v) => (known.has(v.key.toLowerCase()) ? [] : [v.key]))
  if (last(c.iface, 'mtu') && mtu(c) === undefined) out.push(last(c.iface, 'mtu')!.key)
  const given = list(c.iface, 'address')
  const kept = addresses(c)
  out.push(...given.filter((a) => !kept.includes(withPrefix(a))).map((a) => `Address ${a}`))
  return [...new Set(out)]
}
const leftOutNote = (c: Conf, used: string[]): Message[] => {
  const keys = leftOut(c, used)
  return keys.length ? [{ key: 'leftOut', params: { keys: keys.join(', ') } }] : []
}

/** `host:port` as a port, or null. */
const portOf = (endpoint: string) => {
  const port = Number(/^(?:\[[^\]]+\]|[^:[\]\s]+):(\d{1,5})$/.exec(endpoint)?.[1])
  return port >= 1 && port <= 65535 ? port : null
}

/** A file's name without its ending, as a name for what it holds: `peer_phone.conf` → `phone`. */
export const nameFromFile = (file: string) => file.replace(/\.[^.]*$/, '').replace(/^peer_(?=.)/i, '')

const MAX_NAME = 64
/** Comments other tools label a client with: wg-easy, PiVPN, angristan's script, Amnezia, exporters. */
const LABELLED = /^(?:client|user|begin|_?name|friendly_name)(?:\s*[:=]\s*|\s+)(.+)$/i

/** A client's name in the comments of its `[Peer]`: docker-amneziawg's `# peer_phone`, and others' ways. */
function peerName(comments: string[]): string | undefined {
  const found = comments.flatMap((comment) => {
    const text = comment.replace(/^#+\s*/, '').replace(/\s*#+\s*$/, '').trim()
    const label = LABELLED.exec(text)
    // wg-easy puts an id in brackets after it.
    if (label) return [{ rank: 0, name: label[1].replace(/\s*\([^()]*\)$/, '') }]
    // A key or section commented out, or PiVPN's mark after the client above.
    if (!text || /^[\w-]+\s*=|^\[|^end\b/i.test(text)) return []
    return [{ rank: 1, name: text.replace(/^peer_(?=.)/i, '') }]
  })
  const best = found.find((f) => f.rank === 0) ?? found[0]
  return best?.name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, MAX_NAME) || undefined
}

export interface ImportedServer {
  entry: Obj
  clients: ImportedClient[]
  notes: Message[]
}

/** Throws `error`, naming the file when there are several. */
const inFile = (files: ConfFile[], e: unknown): never => {
  if (e instanceof ConfError && files.length === 1) e.file = ''
  throw e
}

/** A server's address with room for more clients: docker-amneziawg and others write it without its network. */
function widened(address: string, peers: Obj[]): string {
  const own = cidr(address)
  if (!own || own.prefix !== 32) return address
  const hosts = peers.flatMap((p) => p.allowed_ips as string[]).map(cidr).filter((c) => c !== null && c.prefix === 32)
  return hosts.every((h) => h!.ip >>> 8 === own.ip >>> 8) ? `${bare(address)}/24` : address
}

/**
 * A server's file as a listener, and its clients' names. With some clients' own files beside it, also
 * those clients' private keys, and the port they connect to. `publicOf` derives a public key.
 */
export async function importServer(
  files: ConfFile[],
  ctx: { usedPorts: PortUse[]; existingNames: string[]; publicOf(privateKey: string): Promise<string> },
): Promise<ImportedServer> {
  try {
    const confs = files.map(parseConf).map((c) => ({ c, kind: confKind(c) }))
    const servers = confs.filter((x) => x.kind === 'server')
    if (!servers.length) throw new ConfError('isClient')
    if (servers.length > 1) throw new ConfError('twoServers')
    const c = servers[0].c
    const block = amnezia(c)
    const peers = c.peers.map((p) => ({ ...peerKeys(c, p), ...peerTunnel(c, p) }) as Obj & { public_key: string; allowed_ips: string[] })
    const own = addresses(c)
    const ips = own.map(bare)

    const names = new Map(c.peers.map((p, i) => [peers[i].public_key, peerName(p.comments)]))
    const keys = new Map<string, string>()
    const strangers: string[] = []
    const theirs: Conf[] = []
    for (const { c: client } of confs.filter((x) => x.kind === 'client')) {
      const key = privateKey(client)
      const pub = await ctx.publicOf(key)
      if (!names.has(pub)) strangers.push(client.file)
      else {
        keys.set(pub, key)
        theirs.push(client)
        // Files of one `name.conf` each; a hand-made comment in the server's says more.
        if (!names.get(pub)) names.set(pub, nameFromFile(client.file).slice(0, MAX_NAME) || undefined)
      }
    }

    const port =
      theirs.map((t) => portOf(last(t.peers[0], 'endpoint')!.text)).find((p) => p !== null) ?? int(c, last(c.iface, 'listenport'), 65535) ?? freePort(ctx.usedPorts)
    // docker-amneziawg's clients ask the server's tunnel address, unless their files say otherwise.
    const resolver = !theirs.length || theirs.some((t) => list(t.iface, 'dns').some((d) => ips.includes(d)))
    const name = freeName(block ? 'amneziawg' : 'wireguard', ctx.existingNames)
    const entry: Obj = {
      name,
      address: `0.0.0.0:${port}`,
      protocol: {
        type: 'wireguard',
        wireguard_name: name,
        private_key: privateKey(c),
        addresses: own.map((a) => widened(a, peers)),
        // shoes drops a client's larger packets.
        mtu: mtu(c) ?? USUAL_MTU,
        ...(block ? { amnezia: block } : {}),
        resource_limits: { ...AMNEZIAWG_LIMITS },
        peers,
      },
      sniff: true,
      // A server like this one let its clients at the networks around it.
      rules: withGuard('local', undefined, resolver && ips.length ? resolverRule(ips, RESOLVER) : undefined),
    }

    const notes: Message[] = [{ key: theirs.length ? 'server' : 'serverPort', params: { port } }]
    if (strangers.length) notes.push({ key: 'strangers', params: { files: strangers.join(', ') } })
    if (peers.some((p) => p.allowed_ips.some((a) => !/\/(32|128)$/.test(a)))) notes.push({ key: 'networks' })
    notes.push(...leftOutNote(c, ['listenport', 'mtu']))
    const clients = peers.flatMap(({ public_key }) => {
      const known = names.get(public_key)
      const private_key = keys.get(public_key)
      return known ? [{ public_key, name: known, ...(private_key ? { private_key } : {}) }] : []
    })
    return { entry, clients, notes }
  } catch (e) {
    return inFile(files, e)
  }
}

/** A client's file as an exit's server (an inline client), and what the file said that it doesn't. */
export function importClient(file: ConfFile): { client: Obj; notes: Message[] } {
  try {
    const c = parseConf(file)
    const block = amnezia(c)
    if (confKind(c) === 'server') throw new ConfError('isServer')
    const [peer] = c.peers
    const endpoint = last(peer, 'endpoint')!
    if (portOf(endpoint.text) === null) throw bad(c, endpoint)
    const size = mtu(c)
    const { allowed_ips, ...tunnel } = peerTunnel(c, peer)
    const client = {
      address: endpoint.text,
      protocol: {
        type: 'wireguard',
        private_key: privateKey(c),
        ...peerKeys(c, peer),
        addresses: addresses(c),
        // Without one shoes sends everything.
        ...((allowed_ips as string[]).length ? { allowed_ips } : {}),
        ...tunnel,
        ...(size ? { mtu: size } : {}),
        ...(block ? { amnezia: block } : {}),
      },
    }
    // The port a client sends from isn't worth a word.
    return { client, notes: leftOutNote(c, ['endpoint', 'mtu', 'listenport']) }
  } catch (e) {
    return inFile([file], e)
  }
}
