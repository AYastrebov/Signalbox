import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockHubFetch, resetMockHub } from '../hub'

async function call(path: string, init?: RequestInit) {
  const res = await mockHubFetch(path, init)
  const text = await res.text()
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null }
}

const put = (yaml: string, ifMatch: string | null, path = '/config', method = 'PUT') =>
  call(path, {
    method,
    headers: ifMatch === null ? {} : { 'If-Match': ifMatch },
    body: JSON.stringify({ custom_yaml: yaml }),
  })

const live = async () => (await call('/config')).headers.get('ETag')!

beforeEach(async () => {
  resetMockHub()
  await call('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin' }) })
})

describe('mock hub auth and status', () => {
  it('rejects a wrong password and signed-out requests', async () => {
    resetMockHub()
    expect((await call('/auth/me')).status).toBe(401)
    expect((await call('/config')).status).toBe(401)
    const bad = await call('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'x' }) })
    expect(bad.status).toBe(401)
  })

  it('keeps the sign-in in sessionStorage across a reload', async () => {
    expect(sessionStorage.getItem('shoes-panel.mock-hub.signed-in')).toBe('1')
    vi.resetModules()
    const reloaded = await import('../hub')
    expect((await reloaded.mockHubFetch('/auth/me')).status).toBe(200)
    await reloaded.mockHubFetch('/auth/logout', { method: 'POST' })
    expect(sessionStorage.getItem('shoes-panel.mock-hub.signed-in')).toBeNull()
  })

  it('works without storage', async () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError')
    })
    resetMockHub()
    const res = await call('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin' }) })
    expect(res.status).toBe(200)
    expect((await call('/auth/me')).status).toBe(200)
    spy.mockRestore()
  })

  it('reports its version and an instance id that holds for the page load, as the hub does', async () => {
    const a = (await call('/status')).body
    expect(a.admin_version).toBe('mock')
    expect(a.instance_id).toMatch(/^[0-9a-f]{16}$/)
    expect((await call('/status')).body.instance_id).toBe(a.instance_id)
  })

  it('offers config-apply', async () => {
    const { body } = await call('/status')
    expect(body.features).toContain('config-apply')
    expect(body.config.live_revision).toBeNull()
  })
})

describe('mock hub config', () => {
  it('GET /config carries an ETag, and the secret stays masked', async () => {
    const res = await call('/config')
    expect(res.status).toBe(200)
    expect(res.headers.get('ETag')).toBe('"0"')
    expect(res.body.main_yaml).toContain('••••••')
    expect(res.body.main_yaml).toBe('- clash_api_address: "127.0.0.1:19090"\n  secret: "••••••"\n')
    expect(res.body.live).toBeNull()
    expect(res.body.schema_version).toBe('panel-0.3.8-5')
  })

  it('PUT without If-Match is 428, malformed is 400', async () => {
    expect((await put('a: 1\n', null)).status).toBe(428)
    expect((await put('a: 1\n', 'abc')).status).toBe(400)
  })

  it('applies (200), moves the ETag, and a repeat is unchanged', async () => {
    const first = await put('- a: 1\n', '"0"')
    expect(first.status).toBe(200)
    expect(first.body.outcome).toBe('applied')
    expect(first.body.revision.id).toBe(1)
    expect(await live()).toBe('"1"')
    const again = await put('- a: 1\n', '"1"')
    expect(again.status).toBe(200)
    expect(again.body.outcome).toBe('unchanged')
    expect((await call('/config/revisions')).body).toHaveLength(1)
  })

  it('a stale If-Match is 412 with the live id', async () => {
    await put('- a: 1\n', '"0"')
    const res = await put('- a: 2\n', '"0"')
    expect(res.status).toBe(412)
    expect(res.body.live).toBe(1)
    expect(res.body.message).toContain('revision 1')
  })

  it('an invalid document is 422 with a yaml problem', async () => {
    const res = await put('a: 1\n# mock: invalid\n', '"0"')
    expect(res.status).toBe(422)
    expect(res.body.problems[0]).toMatchObject({ source: 'yaml', line: 2 })
  })

  it('# mock: silent is 202 unconfirmed and still goes live', async () => {
    const res = await put('# mock: silent\n', '"0"')
    expect(res.status).toBe(202)
    expect(res.body.outcome).toBe('unconfirmed')
    expect(await live()).toBe('"1"')
  })

  it('# mock: reject is 409 rejected and leaves the live revision alone', async () => {
    const res = await put('# mock: reject\n', '"0"')
    expect(res.status).toBe(409)
    expect(res.body.outcome).toBe('rejected')
    expect(res.body.shoes_message).toBe('Reload rejected; current servers retained: mock')
    expect(await live()).toBe('"0"')
  })

  it('a duplicate name is the hub 422 name check: no revision, line of the repeat', async () => {
    const res = await put('- name: a\n- name: b\n- name: a\n', '"0"')
    expect(res.status).toBe(422)
    expect(res.body.problems).toEqual([
      { source: 'rules', line: 3, entry: null, message: 'name `a` is already defined by the custom entry at line 1' },
    ])
    expect(await live()).toBe('"0"')
  })

  it('type: sock is an unknown protocol type', async () => {
    const res = await put('- address: x\n  type: sock\n', '"0"')
    expect(res.status).toBe(409)
    expect(res.body.problems[0]).toMatchObject({ line: 2, message: "unknown protocol type 'sock'" })
  })

  it('check reports the same mistakes as problems without recording anything', async () => {
    const bad = await call('/config/check', { method: 'POST', body: JSON.stringify({ custom_yaml: 'type: sock\n' }) })
    expect(bad.status).toBe(200)
    expect(bad.body.ok).toBe(false)
    expect(bad.body.problems[0].line).toBe(1)
    const good = await call('/config/check', { method: 'POST', body: JSON.stringify({ custom_yaml: 'a: 1\n' }) })
    expect(good.body).toMatchObject({ ok: true, problems: [], impact: { kind: 'reload' } })
    expect((await call('/config/revisions')).body).toEqual([])
  })

  it('# mock: drift shows up on the next GET and blocks writes with 423', async () => {
    await put('# mock: drift\n', '"0"')
    const view = await call('/config')
    expect(view.body.drift).toBe(true)
    const blocked = await put('a: 2\n', '"1"')
    expect(blocked.status).toBe(423)
  })

  it('/status says when the file drifted, and how shoes does', async () => {
    expect((await call('/status')).body).toMatchObject({ shoes: { state: 'ready', restarts: 0 }, config: { drift: false } })
    await put('# mock: shoes-down\n# mock: drift\n', '"0"')
    expect((await call('/status')).body).toMatchObject({ shoes: { state: 'exited', restarts: 4 }, config: { drift: true } })
  })

  it('drift import and overwrite apply; without drift they are 409 No drift', async () => {
    expect((await call('/config/drift/import', { method: 'POST' })).body).toEqual({ message: 'No drift' })
    expect((await call('/config/drift')).status).toBe(409)
    await put('# mock: drift\n', '"0"')
    await call('/config')
    const changed = await call('/config/drift')
    expect(changed.body.on_disk).toContain('# imported from disk')
    expect(changed.body.written).not.toContain('# imported from disk')
    // Overwrite applies the live text again, as the hub does: a new revision.
    const overwrite = await call('/config/drift/overwrite', { method: 'POST' })
    expect(overwrite.status).toBe(200)
    expect(overwrite.body.outcome).toBe('applied')
    expect(overwrite.body.revision).toMatchObject({ id: 2, message: 'Overwrote a hand edit' })
    expect((await call('/config')).body.drift).toBe(false)
    await put('# mock: drift\nb: 1\n', '"2"')
    await call('/config')
    const imported = await call('/config/drift/import', { method: 'POST' })
    expect(imported.status).toBe(200)
    expect(imported.body.outcome).toBe('applied')
    expect(imported.body.revision.message).toBe('Imported from disk after a hand edit')
    const after = await call('/config')
    expect(after.body.drift).toBe(false)
    expect(after.body.custom_yaml).toBe('b: 1\n# imported from disk\n')
  })

  it('an import shoes refuses keeps the drift; one the rules refuse is 422', async () => {
    await put('# mock: drift-reject\n- a: 1\n', '"0"')
    await call('/config')
    const rejected = await call('/config/drift/import', { method: 'POST' })
    expect(rejected.status).toBe(409)
    expect(rejected.body.outcome).toBe('rejected')
    expect((await call('/config')).body.drift).toBe(true)
    resetMockHub()
    await call('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin' }) })
    await put('# mock: drift-invalid\n- a: 1\n', '"0"')
    await call('/config')
    const invalid = await call('/config/drift/import', { method: 'POST' })
    expect(invalid.status).toBe(422)
    expect((await call('/config')).body.drift).toBe(true)
    expect((await call('/config/drift/overwrite', { method: 'POST' })).status).toBe(200)
    expect((await call('/config')).body.drift).toBe(false)
  })

  it('# mock: failed-restored is 409 failed_restored with a message', async () => {
    const res = await put('- a: 1\n# mock: failed-restored\n', '"0"')
    expect(res.status).toBe(409)
    expect(res.body.outcome).toBe('failed_restored')
    expect(res.body.shoes_message).toContain('Reload activation failed')
    expect((await call('/config')).body.live).toBeNull()
  })
})

describe('mock hub revisions', () => {
  it('lists newest first, pages with before, and returns full revisions', async () => {
    await put('- a: 1\n', '"0"')
    await put('- a: 2\n', '"1"')
    await put('- a: 3\n', '"2"')
    const list = await call('/config/revisions')
    expect(list.body.map((r: { id: number }) => r.id)).toEqual([3, 2, 1])
    expect(list.body[0].custom_yaml).toBeUndefined()
    const page = await call('/config/revisions?before=3&limit=1')
    expect(page.body.map((r: { id: number }) => r.id)).toEqual([2])
    const one = await call('/config/revisions/2')
    expect(one.body).toMatchObject({ id: 2, custom_yaml: '- a: 2\n' })
    expect(one.body.rendered_yaml).toContain('••••••')
    expect((await call('/config/revisions/99')).status).toBe(404)
  })

  it('restore needs If-Match and records restored_from', async () => {
    await put('- a: 1\n', '"0"')
    await put('- a: 2\n', '"1"')
    expect((await call('/config/revisions/1/restore', { method: 'POST' })).status).toBe(428)
    expect((await call('/config/revisions/1/restore', { method: 'POST', headers: { 'If-Match': '"1"' } })).status).toBe(412)
    const res = await call('/config/revisions/1/restore', { method: 'POST', headers: { 'If-Match': '"2"' } })
    expect(res.status).toBe(200)
    expect(res.body.revision).toMatchObject({ id: 3, restored_from: 1 })
    expect((await call('/config')).body.custom_yaml).toBe('- a: 1\n')
  })
})

describe('mock hub check order', () => {
  it('drift beats a stale If-Match (423, not 412)', async () => {
    await put('# mock: drift\n', '"0"')
    await call('/config')
    expect((await put('a: 2\n', '"0"')).status).toBe(423)
  })

  it('a stale If-Match beats validation (412, not 422)', async () => {
    await put('- a: 1\n', '"0"')
    expect((await put('# mock: invalid\n', '"0"')).status).toBe(412)
  })

  it('restore of an unknown id without If-Match is 428; with it, 404 Not found', async () => {
    expect((await call('/config/revisions/99/restore', { method: 'POST' })).status).toBe(428)
    const res = await call('/config/revisions/99/restore', { method: 'POST', headers: { 'If-Match': '"0"' } })
    expect(res.status).toBe(404)
    expect(res.body.message).toBe('Not found')
  })
})

describe('mock hub schema', () => {
  it('serves the shoes config schema', async () => {
    const res = await call('/config/schema')
    expect(res.status).toBe(200)
    expect(res.body['x-shoes-version']).toBe('panel-0.3.8-5')
  })
})
