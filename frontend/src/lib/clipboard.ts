/**
 * Copy text. `navigator.clipboard` exists only in secure contexts, and a
 * direct-mode panel may be served over plain HTTP on a LAN address, so fall
 * back to the legacy execCommand path. Returns false when neither works; the
 * caller should then offer a manual copy.
 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Permission denied or document not focused: try the fallback.
    }
  }
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  // Inside an open modal <dialog>, only the dialog's subtree can take focus.
  const host = document.querySelector('dialog[open]') ?? document.body
  host.appendChild(area)
  area.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  area.remove()
  return ok
}

/** Select an element's text so the user can copy it by hand. */
export function selectContents(el: Element) {
  const selection = window.getSelection()
  if (!selection) return
  const range = document.createRange()
  range.selectNodeContents(el)
  selection.removeAllRanges()
  selection.addRange(range)
}
