import type { GenerateKind } from '../../types/hub'

export type Side = 'server' | 'client'

/**
 * Where an inner protocol sits: inside a TLS target (`tls_targets` or `default_tls_target`), a
 * Reality target, a ShadowTLS target, a WebSocket target or XHTTP.
 */
export type Parent = 'tls' | 'reality' | 'shadowtls' | 'websocket' | 'xhttp'

/**
 * How a field is edited when a plain input serves badly. No widget means the
 * form renders it from the schema alone (text, number, switch, enum, or a
 * nested editor for objects and lists).
 */
export type Widget = 'address' | 'certificate' | 'generate' | 'secret' | 'string-list' | 'modifier'

export interface FieldSpec {
  /** The key as shoes writes it (snake_case). */
  key: string
  /** `main` shows by default; `more` sits under "More options". */
  section: 'main' | 'more'
  widget?: Widget
  /** The hub generator behind a `generate` widget. */
  generate?: GenerateKind
  labelKey: string
  helpKey?: string
  /** This key is shoes' alias of another key: forms render the canonical one and write aliases back untouched. */
  aliasOf?: string
}

export interface ProtocolSpec {
  /** The type to write: shoes' canonical spelling, or the one the research recommends. */
  type: string
  /** Other spellings shoes accepts; an adopted entry using one still gets this form. */
  aliases?: string[]
  /** The client side's other spellings, where they differ from `aliases` (port forward: `noop`). */
  clientAliases?: string[]
  sides: Side[]
  docs: string
  titleKey: string
  /** The client picker's title, where the server's says more (TLS: just TLS, not Reality and ShadowTLS). */
  clientTitleKey?: string
  /** The protocol object's own keys, per side. A side the stage doesn't cover is empty. */
  fields: Record<Side, FieldSpec[]>
  /** Wrappers it may sit inside (server side). None: top level only. */
  wrappers?: Parent[]
  /** Wrappers it may sit inside on the client side. None: top level only. */
  clientWrappers?: Parent[]
  /** The client can't carry UDP and has no switch for it: the form shows `forms.client.noUdp`. */
  noUdp?: true
  /**
   * Valid only at hop 0 of a chain (`direct`, WireGuard). XHTTP over QUIC is too, which the
   * field rules check, since it depends on the transport.
   */
  hop0?: true
  /** Must be outermost (Hysteria2, TUIC, WireGuard). */
  outermost?: boolean
  /** The inner protocol it carries (`protocol`) or the key of the targets that each carry one. */
  carries?: 'protocol' | 'targets'
  /** The client side's counterpart: every client wrapper carries one inner `protocol`. */
  clientCarries?: 'protocol'
  /** The listener transport it forces. */
  transport?: 'tcp' | 'quic' | 'udp'
}

/** What the hub's `POST generate/{kind}` returns, as the entries client exposes it (snake_case). */
export interface Generators {
  /**
   * `reality-keypair` and `reality-mldsa65-keypair` give `private_key` / `public_key`;
   * `wireguard-keypair` the same; `ss2022-password` gives `password`; `uuid` gives `uuid`;
   * `vless-encryption` gives `decryption` / `encryption`; `short-id` gives `short_id`.
   */
  generate(kind: GenerateKind, body?: object): Promise<Record<string, string>>
}

/** What a preset must avoid: ports and control names other entries already use, in any source. */
export interface PresetContext {
  /** Ports and inclusive port ranges (`[20000, 20010]`). */
  usedPorts: Array<number | [number, number]>
  existingNames: string[]
}

/** A named starting point that fills several layers of an entry at once. */
export interface Preset {
  id: string
  titleKey: string
  /**
   * Needs a TLS certificate the panel can't make: the entry comes without an identity
   * (`cert` and `key`, or `certificate_source`), and the form opens with that field flagged.
   */
  certificate?: boolean
  /** A note the form shows when it opens from this preset (an i18n key). */
  noteKey?: string
  build(gen: Generators, ctx: PresetContext): Promise<Record<string, unknown>>
}
