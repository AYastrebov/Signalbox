// What a review's two sides are written with. Loaded with the first review (useEntriesPage), since it
// brings the YAML library, which a page's list has no use for.
import { entryToYaml } from '../../forms/entry-yaml'
import type { ManagedEntry } from '../../types/hub'

export { customItems, cutItem, itemHasComments } from '../../forms/custom-items'

type Obj = Record<string, unknown>

/** A preview of the managed part of `panel.shoes.yaml` (the hub renders the real one). */
export function renderManaged(rows: ManagedEntry[]): string {
  return rows
    .filter((r) => r.enabled)
    .map((r) => `# managed: ${r.id}\n${entryToYaml([r.entry])}`)
    .join('')
}

/** `custom` with `entry` appended as one more item, as Edit as YAML does. */
export function appendItem(custom: string, entry: Obj): string {
  const head = custom === '' || custom.endsWith('\n') ? custom : `${custom}\n`
  return head + entryToYaml([entry])
}
