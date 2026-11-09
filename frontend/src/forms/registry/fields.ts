import type { FieldSpec, Parent } from './types'

const camel = (key: string) => key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())

interface Options extends Pick<FieldSpec, 'widget' | 'generate' | 'aliasOf' | 'fields' | 'presence' | 'seed' | 'item'> {
  /** Label under `forms.field.<label>` when it isn't the camelCased key. */
  label?: string
  /** Also has a help text under `forms.help.<label>`. */
  help?: boolean
}

function make(section: FieldSpec['section'], key: string, o: Options = {}): FieldSpec {
  const name = o.label ?? camel(key)
  const spec: FieldSpec = { key, section, labelKey: `forms.field.${name}` }
  if (o.widget) spec.widget = o.widget
  if (o.generate) spec.generate = o.generate
  if (o.aliasOf) spec.aliasOf = o.aliasOf
  if (o.fields) spec.fields = o.fields
  if (o.presence) spec.presence = o.presence
  if (o.seed) spec.seed = o.seed
  if (o.item) spec.item = o.item
  if (o.help) spec.helpKey = `forms.help.${name}`
  return spec
}

/** A field shown by default. */
export const main = (key: string, o?: Options) => make('main', key, o)
/** A field under "More options". */
export const more = (key: string, o?: Options) => make('more', key, o)
/** Shoes' alias of `of`: same label (pass `label` when `of` has its own), never shown twice. */
export const alias = (key: string, of: string, label = camel(of)) => make('more', key, { aliasOf: of, label })

export const docs = (page: string) => `https://shoes-rs.github.io/protocols/${page}/`

/**
 * Every wrapper: what a plain stream protocol (VLESS, Trojan, SOCKS, …) may sit inside. shoes
 * validates TLS and Reality targets in its TLS context and ShadowTLS, WebSocket and XHTTP
 * bodies in its stream context (src/config/validate.rs:2042-2557 at v0.3.7). On the client side
 * every protocol but direct, WireGuard and native QUIC may sit in any of them
 * (validate.rs:1583-1627), and
 * XHTTP only directly inside TLS or Reality.
 */
export const ANY_WRAPPER: Parent[] = ['tls', 'reality', 'shadowtls', 'websocket', 'xhttp']
