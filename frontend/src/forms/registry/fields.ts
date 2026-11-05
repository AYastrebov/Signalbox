import type { FieldSpec } from './types'

const camel = (key: string) => key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())

interface Options extends Pick<FieldSpec, 'widget' | 'generate' | 'aliasOf'> {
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
  if (o.help) spec.helpKey = `forms.help.${name}`
  return spec
}

/** A field shown by default. */
export const main = (key: string, o?: Options) => make('main', key, o)
/** A field under "More options". */
export const more = (key: string, o?: Options) => make('more', key, o)
/** Shoes' alias of `of`: same label, never shown twice. */
export const alias = (key: string, of: string) => make('more', key, { aliasOf: of, label: camel(of) })

export const docs = (page: string) => `https://shoes-rs.github.io/protocols/${page}/`
