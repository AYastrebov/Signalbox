// node --test site/
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fill } from './fill.mjs'

const read = (name) => readFile(new URL(name, import.meta.url), 'utf8')

test('a text can hold quotes and tags without breaking the markup', () => {
  const { html } = fill('<img alt="{{a}}"><p>{{{b}}}</p>', { a: 'the "Add" <button> & more', b: '<a href="/">x</a>' })
  assert.equal(html, '<img alt="the &quot;Add&quot; &lt;button&gt; &amp; more"><p><a href="/">x</a></p>')
})

test('a missing text is an error, and the used ones are known', () => {
  assert.throws(() => fill('{{a}}', {}), /no "a"/)
  assert.throws(() => fill('{{toString}}', {}), /no "toString"/)
  assert.deepEqual([...fill('{{a}}{{{b}}}', { a: '1', b: '2', c: '3' }).used], ['a', 'b'])
})

test('both languages have the same texts, with markup only where the page takes it', async () => {
  const [en, ru, template] = await Promise.all([read('en.json'), read('ru.json'), read('index.html')])
  const texts = [JSON.parse(en), JSON.parse(ru)]
  assert.deepEqual(Object.keys(texts[0]).sort(), Object.keys(texts[1]).sort())
  for (const strings of texts) {
    for (const [key, text] of Object.entries(strings)) {
      if (/<\w/.test(text)) assert.ok(template.includes(`{{{${key}}}}`), `${key} has a tag, so it needs {{{ }}}`)
    }
  }
})

test("the page's elements close in the order they open", async () => {
  const open = []
  const empty = new Set(['meta', 'link', 'img', 'input'])
  for (const [, close, name, self] of (await read('index.html')).matchAll(/<(\/?)([a-z][a-z0-9]*)[^>]*?(\/?)>/g)) {
    if (close) assert.equal(name, open.pop(), `</${name}>`)
    else if (!self && !empty.has(name)) open.push(name)
  }
  assert.deepEqual(open, [])
})
