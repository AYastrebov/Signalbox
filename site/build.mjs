// Builds the landing page into site/dist: index.html in each language, and the
// files they use. No dependencies.
//
//   node site/build.mjs            then open site/dist/index.html through a web server
//
// SITE_URL is the address it will be served from, for links that must be absolute.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const dist = join(here, 'dist')
const site = `${(process.env.SITE_URL ?? 'https://ayastrebov.github.io/Signalbox').replace(/\/+$/, '')}/`
const repo = 'https://github.com/AYastrebov/Signalbox'

const pages = [
  { text: 'en.json', to: 'index.html', '@url': site, '@root': '', '@home': './', '@other': 'ru/', '@font': 'outfit-latin-wght-normal.woff2' },
  { text: 'ru.json', to: 'ru/index.html', '@url': `${site}ru/`, '@root': '../', '@home': 'ru/', '@other': '../', '@font': 'onest-cyrillic-wght-normal.woff2' },
]

const template = await readFile(join(here, 'index.html'), 'utf8')
await rm(dist, { recursive: true, force: true })
await mkdir(join(dist, 'ru'), { recursive: true })

for (const { text, to, ...own } of pages) {
  const strings = JSON.parse(await readFile(join(here, text), 'utf8'))
  const values = { ...strings, ...own, '@site': site, '@repo': repo }
  const used = new Set()
  const html = template.replace(/\{\{([^}]+)\}\}/g, (_, key) => {
    if (!(key in values)) throw new Error(`${text}: no "${key}"`)
    used.add(key)
    return values[key]
  })
  const spare = Object.keys(strings).filter((key) => !used.has(key))
  if (spare.length) throw new Error(`${text}: not on the page: ${spare.join(', ')}`)
  await writeFile(join(dist, to), html)
}

for (const name of ['style.css', 'board.js', 'fonts', 'images']) await cp(join(here, name), join(dist, name), { recursive: true })
await cp(join(root, 'frontend/public/favicon.svg'), join(dist, 'favicon.svg'))
await cp(join(root, 'docs/images/social-preview.png'), join(dist, 'social-preview.png'))
console.log(`site/dist, for ${site}`)
