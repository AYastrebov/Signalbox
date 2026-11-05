import type { GenerateKind } from '../../types/hub'

export type Side = 'server' | 'client'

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
  sides: Side[]
  docs: string
  titleKey: string
  /** The protocol object's own keys, per side. A side the stage doesn't cover is empty. */
  fields: Record<Side, FieldSpec[]>
  /** Wrapper types it may sit inside (server side). */
  wrappers?: string[]
  /** Must be outermost (Hysteria2, TUIC, WireGuard). */
  outermost?: boolean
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

/** A named starting point that fills several layers of an entry at once. */
export interface Preset {
  id: string
  titleKey: string
  build(gen: Generators): Promise<Record<string, unknown>>
}
