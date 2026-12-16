// Safari doesn't focus a button or a link when the mouse (or a finger) presses it, as the other
// browsers do. Whatever gives focus back later (a dialog that closes, a form) would then have
// nothing to give it back to, and it falls to <body>. This focuses the pressed control before
// anything hears the click; where the browser already did, it does nothing.

const CONTROLS = 'button, a[href], summary'

function onClick(e: Event): void {
  // A script's own click() is no press.
  if (!e.isTrusted || !(e.target instanceof Element)) return
  const control = e.target.closest<HTMLElement>(CONTROLS)
  if (!control || control.contains(document.activeElement)) return
  // No ring: the pointer is already there.
  control.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
}

/** Returns the remover. */
export function installClickFocus(target: Document = document): () => void {
  target.addEventListener('click', onClick, true)
  return () => target.removeEventListener('click', onClick, true)
}
