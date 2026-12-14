// Stage 1's presets (specs/27-protocol-forms.md, "Adding a listener"): complete server entries
// on a free port, with keys and IDs from the hub's generators. Each satisfies the field rules,
// except that a preset behind TLS or QUIC has no certificate: the panel can't make one, so the
// identity is left for the operator and the form opens with it flagged (`certificate: true`).
// The identity's widget (IdentityChoice) opens such a preset on the certificate source picker
// when a source exists, and on the certificate and key otherwise.
// The AmneziaWG preset (spec 32) likewise has no client yet, and shoes refuses a WireGuard listener
// without one (`peers: true`).
// sidecar/tests/fixtures/presets/ holds what each builds; the sidecar runs `shoes check` on it.
// Four are recommended in the start dialog, and each says what its short form asks (spec 35).
import { withGuard } from './guard'
import { freeTunnel } from './wireguard'
import type { Generators, Preset, PresetContext } from './registry/types'

type Obj = Record<string, unknown>

export const FIRST_FREE_PORT = 20000

/** A port, or an inclusive range such as a listener's `20000-20010`. */
export type PortUse = number | [number, number]

/** The first port from 20000 up that nothing in `used` covers. */
export function freePort(used: PortUse[]): number {
  const ranges = used.map((u): [number, number] => (typeof u === 'number' ? [u, u] : u)).sort((a, b) => a[0] - b[0])
  let port = FIRST_FREE_PORT
  for (const [from, to] of ranges) if (from <= port && port <= to) port = to + 1
  return port
}

/** `base`, or `base-2`, `base-3`, ... when another entry has the name. */
export function freeName(base: string, existing: string[]): string {
  const taken = new Set(existing)
  if (!taken.has(base)) return base
  let n = 2
  while (taken.has(`${base}-${n}`)) n++
  return `${base}-${n}`
}

const uuid = async (gen: Generators) => (await gen.generate('uuid')).uuid

/** The listener around a protocol: a stable name (so its controller name doesn't depend on position) and a free port. */
const listener = (name: string, ctx: PresetContext, rest: Obj): Obj => ({
  name: freeName(name, ctx.existingNames),
  address: `0.0.0.0:${freePort(ctx.usedPorts)}`,
  ...rest,
})

/** The QUIC listener settings Hysteria2 and TUIC need; clients offer `h3`. */
const quic = (): Obj => ({ transport: 'quic', quic_settings: { alpn_protocols: ['h3'] } })

/** TLS for any server name, the inner protocol behind it; the identity is the operator's. */
const tlsAny = (protocol: Obj): Obj => ({ type: 'tls', default_tls_target: { protocol } })

const REALITY_SNI = 'www.google.com'

/**
 * The AmneziaWG preset's limits, for all its clients together: shoes' own (256 TCP connections of
 * 128 KiB buffers) are small for a server several people use (spec 32, "Measurements"). The buffer
 * sets how fast one connection can be: about 52 Mbit/s at 50 ms. TCP memory is a ceiling, four
 * buffers for every connection at once, and is used as connections move data.
 */
export const AMNEZIAWG_LIMITS = { tcp_buffer_size: 512 * 1024, tcp_memory_bytes: 1024 * 1024 * 1024, max_tcp_connections: 512 }

export const PRESETS: Preset[] = [
  {
    id: 'vless-reality-vision',
    titleKey: 'listeners.preset.vlessRealityVision',
    recommended: true,
    hintKey: 'listeners.preset.hint.vlessRealityVision',
    quick: ['reality-site'],
    // www.google.com works out of the box; the form asks the operator to pick their own `dest`.
    noteKey: 'listeners.preset.realityNote',
    async build(gen, ctx) {
      const [keys, sid, id] = await Promise.all([gen.generate('reality-keypair'), gen.generate('short-id'), uuid(gen)])
      return listener('vless-reality', ctx, {
        protocol: {
          type: 'tls',
          reality_targets: {
            [REALITY_SNI]: {
              dest: `${REALITY_SNI}:443`,
              private_key: keys.private_key,
              short_ids: [sid.short_id],
              // Vision on the Reality target, with plain VLESS inside (validate.rs:1797-1803).
              vision: true,
              protocol: { type: 'vless', user_id: id },
            },
          },
        },
      })
    },
  },
  {
    id: 'amneziawg',
    titleKey: 'listeners.preset.amneziawg',
    recommended: true,
    hintKey: 'listeners.preset.hint.amneziawg',
    quick: ['wireguard-peers'],
    peers: true,
    noteKey: 'listeners.preset.amneziawgNote',
    async build(gen, ctx) {
      const [keys, { amnezia }] = await Promise.all([gen.generate('wireguard-keypair'), gen.generate('amnezia-params', { version: '2.0' })])
      const entry = listener('amneziawg', ctx, {
        protocol: {
          type: 'wireguard',
          // Stays the same when the key changes, unlike the default, the public key.
          wireguard_name: freeName('amneziawg', ctx.existingNames),
          private_key: keys.private_key,
          addresses: [freeTunnel(ctx.usedNetworks)],
          // Gets through mobile and PPPoE paths; a larger one stalls on some.
          mtu: 1280,
          amnezia,
          resource_limits: { ...AMNEZIAWG_LIMITS },
          peers: [],
        },
        // Clients dial addresses, so a rule on a domain needs the name sniffed.
        sniff: true,
        rules: withGuard('private', undefined),
      })
      return entry
    },
  },
  {
    id: 'hysteria2',
    titleKey: 'listeners.preset.hysteria2',
    recommended: true,
    hintKey: 'listeners.preset.hint.hysteria2',
    quick: ['quic-identity'],
    certificate: true,
    async build(gen, ctx) {
      return listener('hysteria2', ctx, { ...quic(), protocol: { type: 'hysteria2', password: await uuid(gen) } })
    },
  },
  {
    id: 'tuic',
    titleKey: 'listeners.preset.tuic',
    quick: ['quic-identity'],
    certificate: true,
    async build(gen, ctx) {
      const [id, password] = await Promise.all([uuid(gen), uuid(gen)])
      return listener('tuic', ctx, { ...quic(), protocol: { type: 'tuic', uuid: id, password } })
    },
  },
  {
    id: 'trojan-tls',
    titleKey: 'listeners.preset.trojanTls',
    quick: ['tls-identity'],
    certificate: true,
    async build(gen, ctx) {
      return listener('trojan', ctx, { protocol: tlsAny({ type: 'trojan', password: await uuid(gen) }) })
    },
  },
  {
    id: 'ss2022',
    titleKey: 'listeners.preset.ss2022',
    recommended: true,
    hintKey: 'listeners.preset.hint.ss2022',
    quick: [],
    async build(gen, ctx) {
      const cipher = '2022-blake3-aes-256-gcm'
      const { password } = await gen.generate('ss2022-password', { cipher })
      return listener('shadowsocks', ctx, { protocol: { type: 'shadowsocks', cipher, password } })
    },
  },
  {
    id: 'anytls',
    titleKey: 'listeners.preset.anytls',
    quick: ['tls-identity'],
    certificate: true,
    async build(gen, ctx) {
      return listener('anytls', ctx, { protocol: tlsAny({ type: 'anytls', users: [{ name: 'user', password: await uuid(gen) }] }) })
    },
  },
  {
    id: 'socks5',
    titleKey: 'listeners.preset.socks5',
    quick: [],
    async build(gen, ctx) {
      // Never an open proxy: a username and a generated password.
      return listener('socks5', ctx, { protocol: { type: 'socks', username: 'user', password: await uuid(gen) } })
    },
  },
  {
    id: 'http',
    titleKey: 'listeners.preset.http',
    quick: [],
    async build(gen, ctx) {
      return listener('http', ctx, { protocol: { type: 'http', username: 'user', password: await uuid(gen) } })
    },
  },
]

export const presetById = (id: string) => PRESETS.find((p) => p.id === id)
