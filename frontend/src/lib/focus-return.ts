// Focus return for controls that disable themselves while they work (the Config page's Apply
// while it checks, a History row's buttons while its revision loads). A browser blurs a focused
// button once it's disabled, so focus falls to <body>; a dialog opened meanwhile has nothing to
// give focus back to when it closes. Record the control first, then put focus back.

/** The focused control, if any (`<body>` is none). */
export function activeControl(): HTMLElement | null {
  const a = document.activeElement
  return a instanceof HTMLElement && a !== document.body ? a : null
}

const usable = (el: HTMLElement | null | undefined): el is HTMLElement => !!el?.isConnected && !(el as HTMLButtonElement).disabled

/**
 * Focus `el` if it's still in the page and enabled, else `fallback()` (made focusable with
 * `tabindex="-1"` when it isn't, as a heading is). Leaves focus alone when something else in the
 * page already has it, such as a dialog's own control.
 */
export function focusBack(el: HTMLElement | null, fallback?: () => HTMLElement | null | undefined): void {
  const now = activeControl()
  if (now && now !== el && usable(now) && !now.closest('dialog:not([open])')) return
  if (usable(el)) {
    el.focus()
    return
  }
  const f = fallback?.()
  if (!f) return
  if (!f.matches('a[href], button, input, select, textarea, [tabindex]')) f.tabIndex = -1
  f.focus()
}
