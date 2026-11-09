// Stands in for codemirror-json-schema's `utils/markdown.js` (vite.config.ts swaps
// it in). The library renders hover docs and schema warnings with markdown-it and
// starts shiki at load, which fetches a JavaScript grammar and two themes. The
// text it renders is the shoes schema's descriptions and its own type and error
// lines: sentences with `code` spans and line breaks, no other markdown. This
// renders that subset.

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c])

/** Escapes `text` and turns its `code` spans (any number of backticks) and line breaks into HTML. */
function inline(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const open = text.indexOf('`', i)
    if (open < 0) break
    let ticks = 1
    while (text[open + ticks] === '`') ticks++
    const fence = '`'.repeat(ticks)
    // The closing run must be exactly as long as the opening one.
    let close = text.indexOf(fence, open + ticks)
    while (close >= 0 && text[close + ticks] === '`') {
      let next = close + ticks
      while (text[next] === '`') next++
      close = text.indexOf(fence, next)
    }
    if (close < 0) {
      out += escape(text.slice(i, open + ticks))
      i = open + ticks
      continue
    }
    let code = text.slice(open + ticks, close).replace(/\n/g, ' ')
    // CommonMark strips one space on each side when both are there (so `` `a` `` can hold a backtick).
    if (/^ .*[^ ].* $/.test(code)) code = code.slice(1, -1)
    out += escape(text.slice(i, open)) + `<code>${escape(code)}</code>`
    i = close + ticks
  }
  out += escape(text.slice(i))
  return out.replace(/\n/g, '<br>')
}

/** The library's `renderMarkdown`: inline HTML, or paragraphs when `inline` is false. */
export function renderMarkdown(markdown: string, isInline = true): string {
  const text = String(markdown ?? '').trim()
  if (isInline) return inline(text)
  return text
    .split(/\n[ \t]*\n+/)
    .filter((p) => p.trim())
    .map((p) => `<p>${inline(p.trim())}</p>`)
    .join('')
}
