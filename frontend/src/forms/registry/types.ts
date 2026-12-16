import type { AmneziaVersion, GenerateKind } from '../../types/hub'

export type Side = 'server' | 'client'

/**
 * Where an inner protocol sits: inside a TLS target (`tls_targets` or `default_tls_target`), a
 * Reality target, a ShadowTLS target, a WebSocket target or XHTTP.
 */
export type Parent = 'tls' | 'reality' | 'shadowtls' | 'websocket' | 'xhttp'

/**
 * How a field is edited when a plain input serves badly. No widget means the
 * form renders it from the schema alone (text, number, switch, enum, or a
 * nested editor for objects and lists). `identity` sits on a TLS target's or `quic_settings`'
 * `certificate_source`: one choice between it and the `cert`/`key` pair beside it, which the
 * field group then doesn't render on their own (IdentityChoice.vue). `range` is a number or a
 * `lo-hi` string. `masked` hides the text as `secret` does, for a secret whose key isn't secret
 * everywhere (Phobos's `key`): forms/secrets.ts knows it by its path.
 */
export type Widget = 'address' | 'certificate' | 'generate' | 'secret' | 'masked' | 'string-list' | 'modifier' | 'identity' | 'range'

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
  /**
   * The keys of the mapping under this one, rendered as a nested group (SubgroupField.vue):
   * `tcp_settings`, `h2mux`, XHTTP `limits` and so on. An emptied group writes no key.
   */
  fields?: FieldSpec[]
  /** The group is on whenever the key is there, even empty (`h2mux`): a switch adds or removes it. */
  presence?: true
  /** What switching a `presence` group on writes first, when a key under it has one value only (Salamander's `type`). */
  seed?: Record<string, unknown>
  /**
   * A list of such mappings (or one on its own), one card each (`users`); the cards' legend and
   * buttons come from `forms.<item>.*` (`legend`, `legendNamed`, `add`, `removeLabelled`).
   */
  item?: string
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
   * `amnezia-params` gives a whole `amnezia` block.
   */
  generate(kind: 'amnezia-params', body?: { version: AmneziaVersion }): Promise<{ amnezia: Record<string, unknown> }>
  generate(kind: GenerateKind, body?: object): Promise<Record<string, string>>
}

/** What a preset must avoid: ports and control names other entries already use, in any source. */
export interface PresetContext {
  /** Ports and inclusive port ranges (`[20000, 20010]`). */
  usedPorts: Array<number | [number, number]>
  existingNames: string[]
  /** The tunnel networks of other WireGuard listeners and TUN devices, in CIDR. */
  usedNetworks: string[]
}

/**
 * What a preset's short form asks beyond the name and the port (spec 35, forms/quick.ts): the
 * site a Reality listener imitates, the certificate of a QUIC listener or of a TLS one, a
 * WireGuard listener's first client. A listener that's already there has its routing too
 * (`quickFor`); the start dialog asks a new one's.
 */
export type QuickField = 'reality-site' | 'quic-identity' | 'tls-identity' | 'wireguard-peers' | 'routing'

/** A named starting point that fills several layers of an entry at once. */
export interface Preset {
  id: string
  titleKey: string
  /** Offered first in the start dialog, with its hint; the others sit under More protocols (spec 35). */
  recommended?: boolean
  /** One line under a recommended preset's name: what it's for and what it needs (an i18n key). */
  hintKey?: string
  /** The short form's fields after the name and the port; none is an empty list. */
  quick: QuickField[]
  /**
   * Needs a TLS certificate the panel can't make: the entry comes without an identity
   * (`cert` and `key`, or `certificate_source`), and the form opens with that field flagged.
   */
  certificate?: boolean
  /** A WireGuard listener with no client yet, which shoes refuses: the form opens with that flagged. */
  peers?: boolean
  /** A note the form shows when it opens from this preset (an i18n key). */
  noteKey?: string
  build(gen: Generators, ctx: PresetContext): Promise<Record<string, unknown>>
}

/** What a Match condition's values are, which picks its editor. */
export type ConditionValue = 'names' | 'cidrs' | 'ports' | 'ranges' | 'choices' | 'group' | 'source' | 'none' | 'legacy' | 'composite'

/** One condition type in a rule's Match: a mask predicate key, a rule-set file, or legacy strings. */
export interface ConditionType {
  /** The predicate key as shoes writes it; `path` is a rule-set file and `legacy` bare mask strings. */
  key: string
  labelKey: string
  value: ConditionValue
  /** For `choices`: the values shoes takes, offered as checkboxes and shown as written. */
  choices?: readonly string[]
  /** Help under the condition, when its meaning needs a line. */
  helpKey?: string
}

/** A rule-set file format and which of `behavior`, `code` and `attributes` it takes. */
export interface RuleSourceFormat {
  format: 'srs' | 'mrs' | 'singbox_json' | 'mihomo_yaml' | 'mihomo_text' | 'geosite_dat' | 'geoip_dat'
  labelKey: string
  /** The extensions shoes detects it by when `format` is absent (none for DAT). */
  extensions: string[]
  behavior: 'required' | 'optional' | 'none'
  /** The behaviors it takes, when it takes one. */
  behaviors?: Array<'domain' | 'ipcidr' | 'classical'>
  /** `code` is required. */
  code: boolean
  attributes: boolean
}

/** A DNS server protocol, by its URL scheme. */
export interface DnsProtocol {
  scheme: 'system' | 'udp' | 'tcp' | 'tls' | 'https' | 'h3'
  labelKey: string
  /** The port shoes uses when the URL has none; `system` has no host or port. */
  port?: number
  /** The path the form starts with (`https`, `h3`). */
  path?: string
  /** Takes `server_name` (the TLS name; it defaults to the host). */
  serverName: boolean
  /** Which routes it takes: none (`system`), direct only (`udp`, `h3`) or any chain. */
  route: 'none' | 'direct' | 'any'
  /** Takes `native_cache_secs` (`system` only). */
  nativeCache: boolean
}

export type CertSourceType = 'files' | 'acme'

/** A limit under `global_settings`: what it counts, and the range shoes takes (inclusive). */
export interface LimitField extends FieldSpec {
  unit: 'count' | 'bytes' | 'seconds'
  min: number
  /** No maximum: any positive count. */
  max?: number
  /** shoes' value when the key is absent; none means unlimited. */
  default?: number
}
