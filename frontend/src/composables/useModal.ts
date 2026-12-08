import { nextTick, watch } from 'vue'

/**
 * Opens and closes a modal `<dialog>` with `open`. `opened` runs as it opens, once its content is
 * in the page (reset state before the dialog is seen in `reset`). The browser gives focus back to
 * the control that opened it.
 */
export function useModal(dialog: () => HTMLDialogElement | null, open: () => boolean, hooks: { reset: () => void; opened: () => void }) {
  watch(
    open,
    async (now) => {
      hooks.reset()
      await nextTick()
      const el = dialog()
      if (!el) return
      if (now && open()) {
        // jsdom has no showModal.
        if (!el.open) {
          if (typeof el.showModal === 'function') el.showModal()
          else el.setAttribute('open', '')
        }
        hooks.opened()
      } else if (el.open) {
        if (typeof el.close === 'function') el.close()
        else el.removeAttribute('open')
      }
    },
    { immediate: true },
  )
}
