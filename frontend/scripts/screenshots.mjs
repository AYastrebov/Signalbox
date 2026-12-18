// Retakes the README's screenshots (docs/images) from the mock hub, so nothing in them is real:
// no server, no traffic, no working key. Playwright isn't a dependency of the panel:
//
//   npm i --no-save playwright && npx playwright install chromium
//   VITE_MOCK_HUB=true npm run dev -- --port 5199 &
//   node scripts/screenshots.mjs [only,these]
//
// The landing page's images (site/images) are WebP made from these: dashboard-light and phones,
// and the two close-ups of the `site` group, which runs only when it's named:
//
//   OUT=/tmp/shots node scripts/screenshots.mjs site
//   cwebp -q 82 /tmp/shots/site-users.png -o ../site/images/users.webp
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = await import(process.env.PLAYWRIGHT ?? 'playwright')
const URL_ = process.env.PANEL_URL ?? 'http://localhost:5199/'
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const OUT = process.env.OUT ?? join(ROOT, 'docs/images')
const only = process.argv[2]?.split(',')
/** Long enough for the traffic chart to fill. */
const WARM_UP = Number(process.env.WARM_UP ?? 120_000)

const preset = async (name) =>
  JSON.parse(await readFile(join(ROOT, `sidecar/tests/fixtures/presets/${name}.json`), 'utf8'))

/** What the pictures add to the config the mock hub starts with (src/mock/demo.ts). */
async function demo() {
  return {
    entries: [{ ...(await preset('amneziawg')), name: 'phones', address: '0.0.0.0:51820' }],
    // By name: a port each for the first, a path each, a client each.
    shared: { reality: { ports: { first: 20000, last: 20049 } }, trojan: {}, phones: {} },
    users: [
      { name: 'Anna', note: 'Phone and laptop', quota: { bytes: 20 * 2 ** 30, reset: 'monthly' } },
      { name: 'Boris', note: '', days: 41 },
      { name: 'Clara', note: 'Family', quota: { bytes: 2 * 2 ** 30, reset: 'daily' } },
      { name: 'Dmitri', note: 'Until the trip is over', days: 9 },
      { name: 'Elif', note: 'Guest', off: true },
    ],
  }
}

/** Runs in the page: fills the mock hub through its own routes. */
async function seed({ entries, shared, users }) {
  const { mockHubFetch } = await import('/src/mock/hub.ts')
  const call = async (method, path, body) => {
    const tag = (await mockHubFetch('/entries')).headers.get('ETag')
    const res = await mockHubFetch(path, { method, headers: { 'If-Match': tag }, body: body && JSON.stringify(body) })
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
    return res.status === 204 ? null : res.json()
  }
  for (const entry of entries) await call('POST', '/entries', { entry })
  const rows = (await call('GET', '/entries')).rows
  for (const [name, how] of Object.entries(shared)) {
    const { id } = rows.find((r) => r.entry?.name === name)
    await call('POST', `/entries/${id}/users`, { shared: true, ...how })
  }
  for (const { days, off, ...user } of users) {
    const expires_at = days ? Math.floor(Date.now() / 1000) + days * 86400 : null
    await call('POST', '/users', { ...user, expires_at, enabled: !off })
  }
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })

/** A signed-in page with the demo server, and `go` between its views without losing it. */
async function open({ theme = 'dark', width = 1360, height = 850, phone = false, locale = 'en' } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: phone ? 3 : 2,
    isMobile: phone,
    hasTouch: phone,
    colorScheme: theme,
    reducedMotion: 'reduce',
    locale,
  })
  await context.addInitScript(
    ([theme, locale]) => {
      const settings = { theme, locale, dateFormat: 'relative', byteUnits: 'binary', idleTimeoutMinutes: 15, probeUrl: 'https://www.gstatic.com/generate_204' }
      localStorage.setItem('panel.settings.v1', JSON.stringify(settings))
      localStorage.setItem('signalbox:share-host', 'proxy.example.com')
    },
    [theme, locale],
  )
  const page = await context.newPage()
  await page.goto(URL_)
  await page.getByLabel('Username').fill('admin')
  await page.getByLabel('Password').fill('admin')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForSelector('.page-title')
  await page.evaluate(seed, await demo())
  const go = async (path) => {
    await page.evaluate((to) => document.querySelector('#app').__vue_app__.config.globalProperties.$router.push(to), path)
    await page.waitForTimeout(900)
  }
  await page.mouse.move(0, 0)
  // It says "mock" here, which the README's caption says better.
  await page.addStyleTag({ content: '.footer-badge { visibility: hidden }' })
  await go('/')
  return { page, go, close: () => context.close() }
}

const settle = (page, ms = 800) => page.waitForTimeout(ms)

const SHOTS = {
  async dashboard(save) {
    for (const theme of ['dark', 'light']) {
      const { page, close } = await open({ theme, height: 1000 })
      await settle(page, WARM_UP)
      await save(page, `dashboard-${theme}`)
      await close()
    }
  },
  async connections(save) {
    const { page, go, close } = await open()
    await go('/connections')
    await settle(page, 4000)
    await save(page, 'connections')
    await close()
  },
  async users(save) {
    const { page, go, close } = await open()
    await go('/users')
    await settle(page)
    await save(page, 'users')
    await page.getByRole('button', { name: 'Send access to Anna' }).click()
    await settle(page, 1200)
    await save(page, 'share')
    await close()
  },
  async listener(save) {
    const { page, go, close } = await open()
    await go('/listeners')
    await page.getByRole('button', { name: 'Add listener' }).click()
    await settle(page)
    await page.getByRole('button', { name: 'Continue' }).click()
    await settle(page, 1500)
    await page.evaluate(() => scrollTo(0, 0))
    await settle(page)
    await save(page, 'form')
    await page.getByRole('button', { name: 'Save' }).first().click()
    await settle(page, 2000)
    // The review opens on its summary; the picture shows the diff behind it too.
    await page.getByText('Show changes').click()
    await settle(page, 1500)
    await save(page, 'review')
    await close()
  },
  /** Close-ups for the landing page (site/), in the light theme. */
  async site(save) {
    const { page, go, close } = await open({ theme: 'light', width: 1180, height: 1000 })
    const card = (selector) => page.locator(selector).first()
    await go('/users')
    await settle(page)
    await save(card('main .data-card'), 'site-users')
    await go('/listeners')
    await page.getByRole('button', { name: 'Add listener' }).click()
    await settle(page)
    await page.getByRole('button', { name: 'Continue' }).click()
    await settle(page, 1500)
    await page.getByRole('button', { name: 'Save' }).first().click()
    await settle(page, 2000)
    await page.getByText('Show changes').click()
    await settle(page, 1500)
    await save(card('dialog[open], [role=dialog]'), 'site-review')
    await close()
  },
  /** Three phones side by side, on nothing, so it sits on either of GitHub's themes. */
  async phones(save) {
    const { page, go, close } = await open({ phone: true, width: 390, height: 844 })
    const shots = []
    const take = async () => shots.push((await page.screenshot()).toString('base64'))
    await settle(page, WARM_UP)
    await take()
    await go('/users')
    await settle(page)
    await take()
    // One button a person, then the listener: the AmneziaWG config is the third of Anna's.
    await page.getByRole('button', { name: 'Send access to Anna' }).click()
    await settle(page, 1200)
    await page.getByRole('button', { name: 'phones', exact: true }).click()
    await settle(page, 1200)
    await take()
    await close()
    const card = await browser.newPage({ viewport: { width: 1200, height: 860 }, deviceScaleFactor: 2 })
    await card.setContent(`<style>
      body { margin: 0; display: flex; gap: 30px; justify-content: center; align-items: center; height: 860px }
      img { width: 360px; border-radius: 44px; border: 9px solid #1c211b; outline: 1px solid #4a5247; box-sizing: border-box }
    </style>${shots.map((s) => `<img src="data:image/png;base64,${s}">`).join('')}`)
    await settle(card)
    await save(card, 'phones', { omitBackground: true })
    await card.close()
  },
  /**
   * For the repository's Settings > Social preview and the landing page's og:image: 1280 x 640.
   * The landing page's route board, in sizes that still read when a chat shows it 400 px wide.
   */
  async social(save) {
    const font = async (file) => (await readFile(join(ROOT, 'site/fonts', file))).toString('base64')
    const [outfit, mono] = await Promise.all([font('outfit-latin-wght-normal.woff2'), font('ibm-plex-mono-latin-500-normal.woff2')])
    const ways = { in: ['VLESS + Reality', 'AmneziaWG', 'Hysteria2', 'Trojan'], out: ['this server', 'another server', 'fastest exit'] }
    const lit = { in: 0, out: 2 }
    // The yard is 276 px high: rows of 60 with 12 between them, and the track from x = 0 to 520.
    const [width, run, main, rail] = [520, 34, 138, 14]
    const y = (side, i) => main + (i - (ways[side].length - 1) / 2) * 72
    const from = (i) => `M0 ${y('in', i)}H${run}L${run + Math.abs(y('in', i) - main)} ${main}`
    const to = (i) => `H${width - run - Math.abs(y('out', i) - main)}L${width - run} ${y('out', i)}H${width}`
    const idle = [...ways.in.map((_, i) => `${from(i)}H${run + y('in', 3) - main}`), ...ways.out.map((_, i) => `M${width / 2} ${main}${to(i)}`)]
    const plates = (side) => ways[side].map((name, i) => `<b class="${i === lit[side] ? 'lit' : ''}">${name}</b>`).join('')
    const card = await browser.newPage({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 1 })
    await card.setContent(`<style>
      @font-face { font-family: Outfit; src: url(data:font/woff2;base64,${outfit}); font-weight: 100 900 }
      @font-face { font-family: Mono; src: url(data:font/woff2;base64,${mono}); font-weight: 500 }
      * { box-sizing: border-box; margin: 0 }
      body { position: relative; height: 640px; overflow: hidden; background: #0b0e0c; color: #e6eae3; font-family: Outfit }
      h1 { position: absolute; left: 64px; top: 56px; font-size: 98px; line-height: .98; font-weight: 600; letter-spacing: -.035em }
      .name { position: absolute; right: 64px; top: 64px; display: flex; align-items: center; gap: 12px; font-size: 36px; font-weight: 600; letter-spacing: -.02em }
      .name svg { width: 52px; color: #b8f34a }
      .yard { position: absolute; left: 64px; top: 308px; display: grid; grid-template-columns: 330px 520px 302px; height: 276px }
      .ways { display: grid; align-content: center; grid-auto-rows: 60px; gap: 12px }
      b { display: flex; align-items: center; padding: 0 20px; font: 500 29px/1 Mono; letter-spacing: -.02em; white-space: nowrap; color: #a3ada0; background: #161b17; border: 2px solid #29322a; border-radius: 8px }
      b.lit { color: #b8f34a; border-color: #b8f34a }
      .track { overflow: visible }
      .track path { fill: none; stroke-width: ${rail}; stroke-linejoin: bevel }
    </style>
    <h1>A signal box for<br>your proxy server</h1>
    <div class="name"><svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-linecap="round">
      <path d="M4.5 22.5h19M14.5 22.5c4 0 4-5.5 9-5.5" stroke-width="1.4" opacity=".45"/>
      <path d="M9 22.5V5.5" stroke-width="1.8"/><path d="M9 9l10.5-4.7" stroke-width="4"/>
      <circle cx="9" cy="15.5" r="2.5" fill="currentColor" stroke="none"/></svg>signalbox</div>
    <div class="yard"><div class="ways">${plates('in')}</div>
      <svg class="track" width="${width}" height="276">
        <g stroke="#2b352c">${idle.map((d) => `<path d="${d}"/>`).join('')}</g>
        <path stroke="#0b0e0c" style="stroke-width:${rail + 4}" d="${from(lit.in)}${to(lit.out)}"/>
        <path class="sections" stroke="#b8f34a" d="${from(lit.in)}${to(lit.out)}"/>
        <g stroke="#b8f34a" stroke-linecap="round">
          <path style="stroke-width:8" d="M${width / 2} ${main - 20}V${main - 128}"/>
          <path style="stroke-width:20" d="M${width / 2} ${main - 112}l64 -30"/>
        </g>
      </svg>
      <div class="ways">${plates('out')}</div></div>`)
    // Whole track sections from end to end, as on the landing page.
    await card.evaluate(() => {
      for (const path of document.querySelectorAll('.track > g:first-child path, .sections')) {
        const length = path.getTotalLength() + 7
        path.setAttribute('stroke-dasharray', `${length / Math.round(length / 58) - 7} 7`)
      }
      return document.fonts.ready
    })
    await save(card, 'social-preview')
    await card.close()
  },
}

await mkdir(OUT, { recursive: true })
for (const [name, take] of Object.entries(SHOTS)) {
  if (only ? !only.includes(name) : name === 'site') continue
  await take(async (target, as, options) => {
    await target.screenshot({ path: join(OUT, `${as}.png`), ...options })
    console.log(as)
  })
}
await browser.close()
