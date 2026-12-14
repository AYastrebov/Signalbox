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

/** The demo server. The listeners' names are those the mock controller has traffic for. */
async function demo() {
  const [reality, hy2, trojan, awg, socks] = await Promise.all(
    ['vless-reality-vision', 'hysteria2', 'trojan-tls', 'amneziawg', 'socks5'].map(preset),
  )
  const target = trojan.protocol.default_tls_target.protocol
  const tls = { cert: '/etc/shoes/tls/fullchain.pem', key: '/etc/shoes/tls/privkey.pem' }
  return {
    entries: [
      { ...reality, name: 'reality', address: '0.0.0.0:443' },
      { ...hy2, name: 'hy2', address: '0.0.0.0:8443', quic_settings: { ...hy2.quic_settings, ...tls } },
      {
        name: 'trojan',
        address: '0.0.0.0:2053',
        protocol: {
          type: 'tls',
          tls_targets: {
            'cdn.example.com': { ...tls, protocol: { type: 'websocket', targets: [{ matching_path: '/ws', protocol: target }] } },
          },
        },
      },
      { ...awg, name: 'phones', address: '0.0.0.0:51820' },
      { ...socks, name: 'local-socks', address: '127.0.0.1:1080' },
    ],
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
      localStorage.setItem('shoes-panel:share-host', 'proxy.example.com')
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
  /** For the repository's Settings > Social preview: 1280 x 640. Needs the dashboard shot. */
  async social(save) {
    const [shot, icon] = await Promise.all([readFile(join(OUT, 'dashboard-dark.png')), readFile(join(ROOT, 'frontend/public/favicon.svg'), 'utf8')])
    const card = await browser.newPage({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 1 })
    await card.goto(URL_) // for the panel's fonts
    await card.evaluate(
      ([shot, icon]) => {
        document.body.innerHTML = `<style>
          .card { position: fixed; inset: 0; background: #070908; color: #eef2ea; font-family: 'Outfit Variable', Outfit, sans-serif; overflow: hidden }
          .card .text { position: absolute; left: 72px; top: 0; bottom: 0; width: 470px; display: flex; flex-direction: column; justify-content: center; gap: 22px }
          .card svg { width: 84px; height: 84px }
          .card h1 { font-size: 68px; line-height: 1; margin: 0; font-weight: 600; letter-spacing: -0.02em }
          .card p { font-size: 29px; line-height: 1.35; margin: 0; color: #a9b3a3 }
          .card img { position: absolute; left: 590px; top: 84px; width: 980px; border-radius: 14px; border: 1px solid #2a3127 }
        </style><div class="card"><div class="text">${icon}<h1>Signalbox</h1><p>Run a multi-protocol proxy server from your browser or your phone</p></div><img src="data:image/png;base64,${shot}"></div>`
      },
      [shot.toString('base64'), icon],
    )
    await settle(card)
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
