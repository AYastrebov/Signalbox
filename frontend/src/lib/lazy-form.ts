import { defineAsyncComponent, h, onScopeDispose, type Component } from 'vue'
import { loadAreas, t } from '../i18n'

/** A form or dialog that loads when it's first shown, with the forms' strings. */
export const lazyForm = <T extends Component>(load: () => Promise<{ default: T }>) =>
  defineAsyncComponent({
    loader: () => Promise.all([load(), loadAreas(['forms'])]).then(([m]) => m.default),
    loadingComponent: () => h('p', { role: 'status' }, t('common.loading')),
  })

/** Runs `task` once the page has settled, or never if the page is left first. */
export function whenIdle(task: () => unknown): void {
  // Safari has no requestIdleCallback.
  const idle = typeof requestIdleCallback === 'function'
  const id = idle ? requestIdleCallback(task, { timeout: 5000 }) : window.setTimeout(task, 1500)
  onScopeDispose(() => (idle ? cancelIdleCallback(id) : clearTimeout(id)))
}
