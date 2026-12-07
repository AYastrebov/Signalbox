// A panel row's More menu on every entries page (specs/27-protocol-forms.md, "Pages"): the
// actions besides Edit, in one order everywhere. Enable or Disable, Move up and Move down where
// the page orders its rows, Reload shoes where shoes reads a file of the row's, Share for a
// listener (spec 29), Edit as YAML,
// then Delete, destructive and last. An action that can't run now stays in place, unavailable
// (Move up on the first row; Edit as YAML on a disabled row, with the reason).
import type { ComposerTranslation } from 'vue-i18n'
import type { ActionMenuItem } from '../common/ActionMenu.vue'
import type { EntryAction } from '../../composables/useEntriesReview'

export type RowMenuAction = EntryAction | 'reload'
/** The Listeners page's menu also offers Share (spec 29), where the row itself doesn't offer Clients. */
export type ListenerMenuAction = RowMenuAction | 'share'

export interface RowMenuOptions {
  /** The row is disabled: it offers Enable, and no Edit as YAML or Reload shoes. */
  off: boolean
  /** Where the page orders its rows (Listeners, Exits): whether the row can move up and down. */
  moves?: { up: boolean; down: boolean }
  /** Reload shoes's label, where shoes reads a file of the row's (rule-set files, a PEM file). */
  reload?: string | null
}

export function rowMenuItems(t: ComposerTranslation, o: RowMenuOptions): ActionMenuItem<RowMenuAction>[] {
  const items: ActionMenuItem<RowMenuAction>[] = [{ id: 'toggle', label: o.off ? t('listeners.actions.enable') : t('listeners.actions.disable'), test: 'action-toggle' }]
  if (o.moves) {
    items.push(
      { id: 'up', label: t('listeners.actions.up'), disabled: !o.moves.up, test: 'action-up' },
      { id: 'down', label: t('listeners.actions.down'), disabled: !o.moves.down, test: 'action-down' },
    )
  }
  if (o.reload && !o.off) items.push({ id: 'reload', label: o.reload, test: 'action-reload' })
  items.push(
    { id: 'toYaml', label: t('listeners.actions.toYaml'), disabled: o.off, hint: o.off ? t('listeners.toYamlDisabled') : undefined, test: 'action-to-yaml' },
    { id: 'delete', label: t('listeners.actions.delete'), danger: true, test: 'action-delete' },
  )
  return items
}

/**
 * A listener's menu: the same items, with Share ahead of Edit as YAML when the hub makes share
 * links for the row. A disabled listener isn't running, so there is nothing to connect to.
 */
export function listenerMenuItems(t: ComposerTranslation, o: RowMenuOptions & { share: boolean }): ActionMenuItem<ListenerMenuAction>[] {
  const items: ActionMenuItem<ListenerMenuAction>[] = rowMenuItems(t, o)
  if (!o.share) return items
  const at = items.findIndex((i) => i.id === 'toYaml')
  items.splice(at, 0, { id: 'share', label: t('listeners.actions.share'), disabled: o.off, hint: o.off ? t('listeners.shareDisabled') : undefined, test: 'action-share' })
  return items
}
