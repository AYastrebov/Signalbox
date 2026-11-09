import { describe, expect, it } from 'vitest'
import { renderMarkdown } from '../schema-markdown'

describe('renderMarkdown', () => {
  it('turns code spans into <code>', () => {
    expect(renderMarkdown('Alias of `client_chain`.')).toBe('Alias of <code>client_chain</code>.')
    expect(renderMarkdown('`enum`: `a` or `b`')).toBe('<code>enum</code>: <code>a</code> or <code>b</code>')
  })

  it('escapes HTML, in text and in code', () => {
    expect(renderMarkdown('a <b> & "c" `<i>`')).toBe('a &lt;b&gt; &amp; &quot;c&quot; <code>&lt;i&gt;</code>')
  })

  it('takes a longer backtick run as the delimiter', () => {
    expect(renderMarkdown('``a`b``')).toBe('<code>a`b</code>')
    expect(renderMarkdown('`` `x` ``')).toBe('<code>`x`</code>')
  })

  it('leaves an unclosed backtick as text', () => {
    expect(renderMarkdown('a `b')).toBe('a `b')
  })

  it('breaks lines inline and makes paragraphs otherwise', () => {
    expect(renderMarkdown('Protocol type.\nhttp: HTTP proxy.')).toBe('Protocol type.<br>http: HTTP proxy.')
    expect(renderMarkdown('One.\n\nTwo `x`.', false)).toBe('<p>One.</p><p>Two <code>x</code>.</p>')
  })
})
