/** Saves text as a file. The type is opaque, so a phone keeps the name's extension. */
export function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  // Inside an open modal dialog the rest of the page is inert, but a click made here still saves.
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
