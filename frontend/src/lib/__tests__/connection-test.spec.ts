import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  testControllerConnection,
  wrongSecretMessage,
  notShoesMessage,
  mixedContentMessage,
  originRefusedMessage,
  unreachableMessage,
} from '../connection-test'
import { setLocale } from '../../i18n'

const httpPage = new URL('http://localhost:5173/settings')
const httpsPage = new URL('https://panel.example.com/settings')

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function run(url: string, fetchImpl: (input: string, init?: RequestInit) => Promise<Response>, page = httpPage) {
  return testControllerConnection(url, 's3cret', fetchImpl, page)
}

describe('testControllerConnection', () => {
  it('reports the version string as-is on success, sending the secret as a Bearer header', async () => {
    const fetchImpl = vi.fn(async () => json({ version: 'shoes 0.3.7', meta: false }))
    const r = await run('http://10.0.0.1:9090/', fetchImpl)
    expect(r).toEqual({ ok: true, message: 'Connected — shoes 0.3.7' })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://10.0.0.1:9090/version')
    expect(init.headers).toEqual({ Authorization: 'Bearer s3cret' })
  })

  it('maps 401 to a wrong secret', async () => {
    expect(await run('http://c:9090', async () => json({ message: 'Unauthorized' }, 401))).toEqual({
      ok: false,
      message: wrongSecretMessage(),
    })
  })

  it('maps 403 to the refused origin, naming the panel origin verbatim', async () => {
    const r = await run('http://c:9090', async () => json({ message: 'Origin is not allowed' }, 403))
    expect(r.ok).toBe(false)
    expect(r.message).toBe(originRefusedMessage('http://localhost:5173'))
    expect(r.message).toContain('http://localhost:5173')
  })

  it('flags mixed content when an https page calls an http controller', async () => {
    const r = await run('http://c:9090', async () => Promise.reject(new TypeError('Failed to fetch')), httpsPage)
    expect(r).toEqual({ ok: false, message: mixedContentMessage() })
  })

  it('maps other network errors to unreachable-or-CORS with the panel origin', async () => {
    const r = await run('https://c:9090', async () => Promise.reject(new TypeError('Failed to fetch')), httpsPage)
    expect(r).toEqual({ ok: false, message: unreachableMessage('https://panel.example.com') })
  })

  it('reports a timeout as unreachable', async () => {
    const r = await run('http://c:9090', async () =>
      Promise.reject(new DOMException('signal timed out', 'TimeoutError')),
    )
    expect(r.ok).toBe(false)
    expect(r.message).toContain("didn't answer")
  })

  it('maps 404 and a 200 without a version to "not a shoes controller"', async () => {
    expect((await run('http://c', async () => json({ message: 'Not found' }, 404))).message).toBe(notShoesMessage())
    expect((await run('http://c', async () => new Response('<html>', { status: 200 }))).message).toBe(notShoesMessage())
  })

  it('passes other statuses through with their message', async () => {
    const r = await run('http://c', async () => json({ message: 'controller not ready' }, 503))
    expect(r).toEqual({ ok: false, message: 'The controller answered HTTP 503: controller not ready.' })
  })

  it('rejects non-http URLs without fetching', async () => {
    const fetchImpl = vi.fn()
    const r = await run('ftp://c', fetchImpl)
    expect(r.ok).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('testControllerConnection body timeout', () => {
  it('reports a stall after the headers as a timeout, not as "not shoes"', async () => {
    const body = {
      status: 200,
      ok: true,
      text: () => Promise.reject(new DOMException('signal timed out', 'TimeoutError')),
    } as unknown as Response
    const r = await testControllerConnection('http://c:9090', 's', async () => body, new URL('http://localhost:5173/'))
    expect(r.ok).toBe(false)
    expect(r.message).toContain("didn't answer")
  })
})

describe('testControllerConnection in Russian', () => {
  afterEach(() => setLocale('en'))

  it('words the result in the active locale, keeping the controller version verbatim', async () => {
    await setLocale('ru')
    expect(await run('http://c:9090', async () => json({}, 401))).toEqual({ ok: false, message: 'Неверный секрет.' })
    expect((await run('http://c:9090', async () => json({ version: 'shoes 0.3.7' }))).message).toBe('Подключено — shoes 0.3.7')
  })
})
