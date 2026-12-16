// What a change to an entry is, in words, for the review (specs/35-simpler-flows.md, "Summary
// first"): what an added listener is and where it listens, and which settings of a changed entry
// differ. Only where they are, never what they hold: a secret's value isn't read for the summary.
// Nothing is imported: the review dialog reads this on the Config page too, which loads no forms.
type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)

export interface ChangeSummary {
  /** A new listener: its protocol layers (`VLESS · Reality · Vision`) and its address as written. */
  added?: { what: string; where: string }
  /** A changed entry: the path of every setting that differs, outermost key first. */
  changed?: string[][]
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * Where two entries differ: a mapping is walked key by key; anything else (a string, a number,
 * a list) is one setting. A key only one side has is one setting too, whatever is under it.
 */
export function changedPaths(before: unknown, after: unknown, at: string[] = []): string[][] {
  if (isObj(before) && isObj(after)) {
    const keys = [...Object.keys(after), ...Object.keys(before).filter((k) => !Object.hasOwn(after, k))]
    return keys.flatMap((k) => changedPaths(before[k], after[k], [...at, k]))
  }
  return same(before, after) ? [] : [at]
}

/** Keys of a listener whose label in `forms.field.*` isn't their own name: the registry's `label`s. */
const LABELS: Record<string, string> = {
  vision: 'tlsVision',
  addresses: 'wgAddresses',
  amnezia: 'amneziaServer',
  mtu: 'wgMtu',
  mode: 'xhttpMode',
  host: 'xhttpHost',
  limits: 'xhttpLimits',
  obfs: 'salamander',
}

/** Where a setting's label is: `user_id` at `forms.field.userId`. */
export const settingKey = (key: string) => `forms.field.${Object.hasOwn(LABELS, key) ? LABELS[key] : key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())}`

/**
 * Names for the settings at `paths`, each once and in order: a path is named by its innermost
 * key that `label` knows (a map's keys, such as a Reality target's server name, are skipped),
 * else by its outermost key as written.
 */
export function settingNames(paths: string[][], label: (key: string) => string | null): string[] {
  const out: string[] = []
  for (const path of paths) {
    let name: string | null = null
    for (let i = path.length - 1; i >= 0 && name === null; i--) name = label(path[i])
    const shown = name ?? path[0] ?? ''
    if (shown && !out.includes(shown)) out.push(shown)
  }
  return out
}
