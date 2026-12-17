import { beforeEach, describe, expect, it } from 'vitest'
import { amneziaRules, amneziaVersion, amneziaWarnings } from '../../forms/amnezia'
import { mockHubFetch, resetMockHub } from '../hub'

async function call(path: string, init?: RequestInit) {
  const res = await mockHubFetch(path, init)
  const text = await res.text()
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null }
}

const send = (method: string, path: string, body: unknown, ifMatch: string | null) =>
  call(path, {
    method,
    headers: ifMatch === null ? {} : { 'If-Match': ifMatch },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const live = async () => (await call('/entries')).headers.get('ETag')!
const rows = async () => (await call('/entries')).body.rows as Array<Record<string, any>>
const server = (name: string, port = 8000) => ({
  address: `0.0.0.0:${port}`,
  protocol: { type: 'socks', username: 'u', password: 'p' },
  name,
})
const add = async (entry: object, extra: object = {}) => send('POST', '/entries', { entry, ...extra }, await live())

beforeEach(async () => {
  resetMockHub()
  await call('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin' }) })
})

describe('mock hub entries: listing', () => {
  it('lists custom and main rows with an ETag, panel rows first', async () => {
    const res = await call('/entries')
    expect(res.status).toBe(200)
    expect(res.headers.get('ETag')).toBe('"0"')
    expect(res.body.live).toBeNull()
    const list = res.body.rows
    expect(list.map((r: any) => r.source)).toEqual(['custom', 'main'])
    expect(list[0]).toMatchObject({ index: 0, kind: 'server', type: 'shadowsocks' })
    expect(list[1]).toMatchObject({ source: 'main', kind: 'clash_api' })
    expect(list[1].entry.secret).not.toContain('example')
  })

  it('needs a session', async () => {
    resetMockHub()
    expect((await call('/entries')).status).toBe(401)
    expect((await call('/generate/uuid', { method: 'POST' })).status).toBe(401)
  })

  it('lists an item JSON cannot hold as unknown with a null entry', async () => {
    const cfg = await call('/config')
    const res = await send('PUT', '/config', { custom_yaml: '- just a string\n' }, cfg.headers.get('ETag'))
    expect(res.status).toBe(200)
    const custom = (await rows()).find((r) => r.source === 'custom')!
    expect(custom).toMatchObject({ kind: 'unknown', entry: null })
    expect((await send('POST', '/entries/adopt', { index: 0 }, await live())).status).toBe(422)
  })
})

describe('mock hub entries: mutations', () => {
  it('adds a row, applies it, and shows it in History and the config view', async () => {
    const res = await add(server('edge'), { note: 'first' })
    expect(res.status).toBe(200)
    expect(res.body.outcome).toBe('applied')
    expect(res.body.revision.message).toBe('Add listener edge')
    const panel = (await rows()).filter((r) => r.source === 'panel')
    expect(panel).toEqual([
      expect.objectContaining({ id: 1, index: 0, kind: 'server', type: 'socks', name: 'edge', enabled: true, note: 'first' }),
    ])
    const cfg = await call('/config')
    expect(cfg.body.managed).toHaveLength(1)
    expect(cfg.body.rendered_yaml).toContain('# managed: 1')
    expect(cfg.body.rendered_yaml).toContain('name: edge')
    const revs = await call('/config/revisions')
    expect(revs.body[0].message).toBe('Add listener edge')
    expect(((await call(`/config/revisions/${revs.body[0].id}`)).body.managed as unknown[]).length).toBe(1)
  })

  it('gives new rows the largest id plus one and honours position', async () => {
    await add(server('a', 1))
    await add(server('b', 2))
    await add(server('c', 3), { position: 0 })
    expect((await rows()).filter((r) => r.source === 'panel').map((r) => [r.id, r.name])).toEqual([[3, 'c'], [1, 'a'], [2, 'b']])
    expect((await add(server('d', 4), { position: 9 })).status).toBe(422)
  })

  it('answers a stale If-Match with 412 before looking anything up', async () => {
    await add(server('edge'))
    const res = await send('PUT', '/entries/999', { entry: server('x') }, '"0"')
    expect(res.status).toBe(412)
    expect(res.body.live).toBe(1)
    expect((await send('POST', '/entries', { entry: server('x') }, '"0"')).status).toBe(412)
    expect((await send('POST', '/entries', { entry: server('x') }, null)).status).toBe(428)
  })

  it('accepts one name in different kinds, refuses it among control names', async () => {
    await add(server('edge'))
    const cfg = await call('/config')
    const etag = cfg.headers.get('ETag')
    const other = await send('PUT', '/config', { custom_yaml: '- rule_group: edge\n  rules: []\n' }, etag)
    expect(other.status).not.toBe(422)
    const cfg2 = await call('/config')
    const clash = await send('PUT', '/config', { custom_yaml: '- client_group: edge\n  client_proxies: []\n' }, cfg2.headers.get('ETag'))
    expect(clash.status).toBe(422)
    expect(clash.body.problems[0].message).toBe("client group `edge` is already defined by the panel's listener `edge`")
  })

  it('refuses a duplicate name with the hub wording, and a clash from the editor', async () => {
    await add(server('edge'))
    const dup = await add(server('edge', 2))
    expect(dup.status).toBe(422)
    expect(dup.body.problems[0].message).toBe("name `edge` is already defined by the panel's listener `edge`")
    const cfg = await call('/config')
    const clash = await send('PUT', '/config', { custom_yaml: '- address: 0.0.0.0:1\n  protocol: {type: socks}\n  name: edge\n' }, cfg.headers.get('ETag'))
    expect(clash.status).toBe(422)
    expect(clash.body.problems[0].message).toContain("the panel's listener `edge`")
  })

  it('refuses the controller entry: it lives in main.yaml', async () => {
    const res = await add({ clash_api_address: '127.0.0.1:9090', secret: 's' })
    expect(res.status).toBe(422)
    expect(res.body.message).toBe('The controller is defined in main.yaml')
    expect((await send('POST', '/entries/check', { entry: { clash_api_path: '/x' } }, null)).status).toBe(422)
  })

  it('accepts stage 4 kinds and names their revisions', async () => {
    const status = await call('/status')
    expect(status.body.features).toEqual(expect.arrayContaining(['forms-routing', 'forms-certificates', 'forms-global']))
    expect(status.body.dirs).toEqual({ config: '/etc/signalbox', data: '/var/lib/signalbox' })
    const history = async () => (await call('/config/revisions')).body.map((r: { message: string }) => r.message)
    const entries: Array<[object, string]> = [
      [{ rule_group: 'web', rules: [{ masks: '0.0.0.0/0', action: 'allow' }] }, 'rule group web'],
      [{ rule_source_group: 'lists', rules: ['ads.srs'] }, 'rule-set group lists'],
      [{ dns_group: 'resolvers', dns_servers: ['1.1.1.1'] }, 'DNS group resolvers'],
      [{ certificate_source: 'main', type: 'files', cert: 'a.pem', key: 'b.pem' }, 'certificate main'],
      [{ pem: 'ca', path: 'ca.pem' }, 'PEM ca'],
      [{ global_settings: { max_connections: 100 } }, 'global settings'],
      [{ cache_file_path: 'cache.json' }, 'selection cache'],
    ]
    for (const [entry, label] of entries) {
      const res = await add(entry)
      expect(res.status, label).toBe(200)
      expect(res.body.revision.message).toBe(`Add ${label}`)
    }
    const list = (await rows()).filter((r) => r.source === 'panel')
    expect(list.map((r) => r.kind)).toEqual(['rule_group', 'rule_source_group', 'dns_group', 'certificate_source', 'pem', 'global_settings', 'cache_file'])
    expect(list.map((r) => r.name)).toEqual(['web', 'lists', 'resolvers', 'main', 'ca', undefined, undefined])
    const limits = list[5]
    await send('PUT', `/entries/${limits.id}`, { entry: { global_settings: { max_connections: 5 } } }, await live())
    await send('PUT', `/entries/${limits.id}`, { entry: { global_settings: { max_connections: 5 } }, enabled: false }, await live())
    await send('POST', `/entries/${list[0].id}/move`, { position: 3 }, await live())
    await send('POST', `/entries/${list[4].id}/to-yaml`, {}, await live())
    await send('DELETE', `/entries/${list[6].id}`, undefined, await live())
    expect((await history()).slice(0, 5)).toEqual([
      'Delete selection cache',
      'Move PEM ca to YAML',
      'Move rule group web',
      'Disable global settings',
      'Change global settings',
    ])
    expect((await send('POST', '/entries/check', { entry: { pem: 'x', data: 'd' } }, null)).status).toBe(200)
  })

  it('refuses a second global_settings, counting global_limits', async () => {
    const twice = "global_settings is already defined by the panel's global settings; shoes allows one"
    expect((await add({ global_settings: { max_connections: 1 } })).status).toBe(200)
    const again = await add({ global_settings: { max_connections: 2 } })
    expect(again.status).toBe(422)
    expect(again.body.problems[0].message).toBe(twice)
    // In the YAML editor's text, too, under the old name.
    const cfg = await call('/config')
    const custom = await send('PUT', '/config', { custom_yaml: '- global_limits:\n    max_streams: 3\n' }, cfg.headers.get('ETag'))
    expect(custom.status).toBe(422)
    expect(custom.body.problems[0]).toMatchObject({ line: 1, message: twice })
    const check = await send('POST', '/entries/check', { entry: { global_settings: null } }, null)
    expect(check.body.problems[0].message).toBe(twice)
    // Editing the one there is is fine.
    expect((await send('POST', '/entries/check', { entry: { global_settings: null }, id: 1 }, null)).body.ok).toBe(true)
  })

  it('refuses an entry written with global_limits, the old name', async () => {
    const old = { global_limits: { max_connections: 1 } }
    const res = await add(old)
    expect(res.status).toBe(422)
    expect(res.body.message).toBe('Write `global_settings`: `global_limits` is its old name')
    expect((await send('POST', '/entries/check', { entry: old }, null)).status).toBe(422)
  })

  it('puts rule groups and rule-set groups in one namespace', async () => {
    expect((await add({ rule_group: 'lists', rules: [{ masks: 'a.example', action: 'block' }] })).status).toBe(200)
    const res = await add({ rule_source_group: 'lists', rules: ['ads.srs'] })
    expect(res.status).toBe(422)
    expect(res.body.problems[0].message).toBe("rule-set group `lists` is already defined by the panel's rule group `lists`")
    // Still apart from the other namespaces.
    expect((await add({ rule_source_group: 'edge', rules: ['ads.srs'] })).status).toBe(200)
  })

  it("claims a control name for a client group's named chain member", async () => {
    expect((await add(server('edge'))).status).toBe(200)
    const res = await add({ client_group: 'g', type: 'selector', client_chains: [{ name: 'edge', chain: ['direct'] }, { chain: ['direct'] }] })
    expect(res.status).toBe(422)
    expect(res.body.problems[0].message).toBe("name `edge` is already defined by the panel's listener `edge`")
    // An unnamed member or a rule chain's `name` claims nothing.
    expect((await add({ client_group: 'h', client_chain: { chain: ['direct'] } })).status).toBe(200)
  })

  it('refuses a cache_file_path the custom YAML already has (the panel row renders first)', async () => {
    const cfg = await call('/config')
    expect((await send('PUT', '/config', { custom_yaml: '- cache_file_path: a.json\n' }, cfg.headers.get('ETag'))).status).toBe(200)
    const again = await add({ cache_file_path: 'b.json' })
    expect(again.status).toBe(422)
    expect(again.body.problems[0]).toMatchObject({ line: 1, message: "cache_file_path is already defined by the panel's selection cache; shoes allows one" })
  })

  it('cache path change is a restart', async () => {
    const check = (entry: object, id?: number) => send('POST', '/entries/check', { entry, id }, null)
    expect((await check({ cache_file_path: 'a.json' })).body.impact).toEqual({ kind: 'restart', dropped: [], downloads: false })
    expect((await add({ cache_file_path: 'a.json' })).status).toBe(200)
    expect((await check({ cache_file_path: 'a.json' }, 1)).body.impact).toEqual({ kind: 'reload', dropped: [], downloads: false })
    expect((await check({ cache_file_path: 'b.json' }, 1)).body.impact).toEqual({ kind: 'restart', dropped: [], downloads: false })
    // Turning the row off removes the path: the Disable review's check.
    const off = await send('POST', '/entries/check', { entry: { cache_file_path: 'a.json' }, id: 1, enabled: false }, null)
    expect(off.body.impact).toEqual({ kind: 'restart', dropped: [], downloads: false })
    expect((await check(server('edge'))).body.impact).toEqual({ kind: 'reload', dropped: [], downloads: false })
    // The editor's check sees it too: adding one in the custom text is a restart.
    resetMockHub()
    await call('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin' }) })
    const editor = await send('POST', '/config/check', { custom_yaml: '- cache_file_path: c.json\n' }, null)
    expect(editor.body.impact).toEqual({ kind: 'restart', dropped: [], downloads: false })
  })

  it('a rule_cache_dir change is a restart; an NTP change reloads (spec 28 B3)', async () => {
    const check = (entry: object, id?: number) => send('POST', '/entries/check', { entry, id }, null)
    const settings = (extra: object) => ({ global_settings: { max_connections: 10, ...extra } })
    expect((await add(settings({}))).status).toBe(200)
    expect((await check(settings({ ntp: { server: 'time.example:123' } }), 1)).body.impact).toEqual({ kind: 'reload', dropped: [], downloads: false })
    expect((await check(settings({ rule_cache_dir: '/var/lib/signalbox/rule-cache' }), 1)).body.impact).toEqual({ kind: 'restart', dropped: [], downloads: false })
  })

  it('a remote rule-set source downloads on its first apply only (spec 28 B11)', async () => {
    const check = (entry: object, id?: number) => send('POST', '/entries/check', { entry, id }, null)
    const group = (url: string) => ({ rule_source_group: 'lists', rules: [{ url, download: { client_chain: 'direct', bootstrap_url: 'system' } }] })
    expect((await check(group('https://example.net/a.srs'))).body.impact).toEqual({ kind: 'reload', dropped: [], downloads: true })
    expect((await add(group('https://example.net/a.srs'))).status).toBe(200)
    // Live now, so the mock's cache has it; a new URL downloads again.
    expect((await check(group('https://example.net/a.srs'), 1)).body.impact.downloads).toBe(false)
    expect((await check(group('https://example.net/b.srs'), 1)).body.impact.downloads).toBe(true)
  })

  it('gives an enabled listener its share links, as the hub does (spec 29)', async () => {
    const share = (id: number, body: object) => send('POST', `/entries/${id}/share`, body, null)
    const reality = { name: 'r', address: '0.0.0.0:2083', protocol: { type: 'tls', reality_targets: { 'www.example.com': { private_key: 'k', short_ids: ['ab'], vision: true, protocol: { type: 'vless', user_id: 'id-1' } } } } }
    expect((await add(reality)).status).toBe(200)
    expect((await add({ client_group: 'nl', client_chains: [{ chain: ['direct'] }] })).status).toBe(200)
    const ok = await share(1, { host: 'vpn.example.com' })
    expect(ok.status).toBe(200)
    expect(ok.body.unsupported).toEqual([])
    expect(ok.body.links).toHaveLength(1)
    expect(ok.body.links[0]).toMatchObject({ label: '', protocol: 'vless', assumed: ['fp'] })
    expect(ok.body.links[0].uri).toMatch(/^vless:\/\/id-1@vpn\.example\.com:2083\?encryption=none&security=reality&sni=www\.example\.com&pbk=[^&]+&sid=ab&fp=chrome&flow=xtls-rprx-vision&type=tcp#r$/)
    // The private key never leaves the hub.
    expect(JSON.stringify(ok.body)).not.toContain('"k"')
    expect((await share(1, { host: 'vpn.example.com', port: 443 })).body.links[0].uri).toContain('@vpn.example.com:443?')
    // Not a listener, a bad address, an unknown row, a disabled one.
    expect((await share(2, { host: 'vpn.example.com' })).status).toBe(422)
    expect((await share(1, { host: 'http://x/' })).body).toEqual({ message: 'host must be a hostname or an IP address' })
    expect((await share(9, { host: 'vpn.example.com' })).status).toBe(404)
    expect((await send('PUT', '/entries/1', { entry: reality, enabled: false }, await live())).status).toBe(200)
    expect((await share(1, { host: 'vpn.example.com' })).status).toBe(404)
    // A YAML editor listener, by its item index and the live revision.
    const put = await send('PUT', '/config', { custom_yaml: '- name: edge\n  address: 0.0.0.0:1080\n  protocol:\n    type: socks\n', message: 'm' }, await live())
    expect(put.status).toBe(200)
    const custom = await send('POST', '/entries/share', { index: 0, host: 'vpn.example.com' }, await live())
    expect(custom.body.links[0].uri).toBe('socks://vpn.example.com:1080#edge')
    expect((await send('POST', '/entries/share', { index: 5, host: 'vpn.example.com' }, await live())).status).toBe(404)
    expect((await send('POST', '/entries/share', { index: 0, host: 'vpn.example.com' }, '"0"')).status).toBe(412)
  })

  it('accepts client groups and names their revisions', async () => {
    const status = await call('/status')
    expect(status.body.features).toContain('forms-exits')
    const group = { client_group: 'nl', client_proxies: [{ address: 'a:1', protocol: { type: 'socks' } }] }
    expect((await add(group)).status).toBe(200)
    const history = async () => (await call('/config/revisions')).body
    expect(JSON.stringify(await history())).toContain('Add exit nl')
    const id = (await rows())[0].id
    await send('PUT', `/entries/${id}`, { entry: { ...group, client_proxies: [] } }, await live())
    expect(JSON.stringify(await history())).toContain('Edit exit nl')
    await send('PUT', `/entries/${id}`, { entry: { ...group, client_proxies: [] }, enabled: false }, await live())
    expect(JSON.stringify(await history())).toContain('Disable exit nl')
    expect((await send('POST', '/entries/check', { entry: group }, null)).status).toBe(200)
  })

  it('refuses an inline client named like a listener, or like another client of its item', async () => {
    await add(server('edge'))
    const hop = (name: string) => ({ name, address: 'a:1', protocol: { type: 'socks' } })
    const clash = await add({ client_group: 'g', client_proxies: [hop('edge')] })
    expect(clash.status).toBe(422)
    expect(clash.body.problems[0].message).toBe("name `edge` is already defined by the panel's listener `edge`")
    const twice = await add({ client_group: 'g2', client_proxies: [hop('x'), { chain: [hop('x')] }] })
    expect(twice.status).toBe(422)
    expect(twice.body.problems[0].message).toBe("name `x` is defined more than once in the panel's exit `g2`")
    const own = await add({ client_group: 'g3', client_proxies: [hop('g3')] })
    expect(own.status).toBe(422)
    // a block rule's clients claim nothing, and a string hop is a group reference, not a name:
    // no group `edge` exists, so shoes refuses it for that, not for a clash
    const quiet = await add({ ...server('s2', 9), rules: [{ action: 'block', client_chain: hop('edge') }] })
    expect(quiet.status).toBe(200)
    const hop2 = await add({ ...server('s3', 10), rules: [{ masks: '0.0.0.0/0', action: 'allow', client_chain: ['edge'] }] })
    expect(hop2.status).toBe(409)
    expect(hop2.body.shoes_message).toBe('Unknown client group: edge')
  })

  it("refuses shoes' reserved names with the hub wording (names.rs `reserved`)", async () => {
    const global = await add(server('GLOBAL'))
    expect(global.status).toBe(422)
    expect(global.body.problems[0].message).toBe("name `GLOBAL` is reserved by shoes' controller, in the panel's listener `GLOBAL`")
    const direct = await add({ client_group: 'direct', client_proxies: [{ name: 'REJECT', address: 'a:1', protocol: { type: 'socks' } }] })
    expect(direct.body.problems.map((p: { message: string }) => p.message)).toEqual([
      "client group `direct` is shoes' built-in group, in the panel's exit `direct`",
      "name `REJECT` is reserved by shoes' controller, in the panel's exit `direct`",
    ])
    expect((await add(server('direct'))).status).toBe(200)
  })

  it('refuses a reference to a client group no rendered entry defines, in check and apply, as shoes does', async () => {
    const nl = { client_group: 'nl', client_proxies: ['direct'] }
    const auto = { client_group: 'auto', type: 'url-test', url: 'https://www.gstatic.com/generate_204', client_proxies: ['nl'] }
    expect((await add(nl)).status).toBe(200)
    expect((await add(auto)).status).toBe(200)
    // Renaming nl leaves auto naming a group that's gone.
    const check = await send('POST', '/entries/check', { entry: { ...nl, client_group: 'nl2' }, id: 1 }, null)
    expect(check.body).toMatchObject({ ok: false, impact: null })
    expect(check.body.problems.map((p: { message: string }) => p.message)).toEqual(["Client group 'auto' references unknown group 'nl'"])
    const rename = await send('PUT', '/entries/1', { entry: { ...nl, client_group: 'nl2' } }, await live())
    expect(rename.status).toBe(409)
    expect(rename.body).toMatchObject({ outcome: 'check_failed', shoes_message: "Client group 'auto' references unknown group 'nl'" })
    // A disabled group isn't rendered, so it defines nothing.
    const off = await send('PUT', '/entries/1', { entry: nl, enabled: false }, await live())
    expect(off.body.shoes_message).toBe("Client group 'auto' references unknown group 'nl'")
    expect((await send('DELETE', '/entries/1', undefined, await live())).status).toBe(409)
    // A group in the YAML editor counts: references cross sources.
    const cfg = await call('/config')
    expect((await send('PUT', '/config', { custom_yaml: '- client_group: de\n  client_proxies: [direct]\n' }, cfg.headers.get('ETag'))).status).toBe(200)
    expect((await add({ client_group: 'pick', type: 'selector', client_proxies: ['de', 'direct'] })).status).toBe(200)
  })

  it('replaces, disables and reports 404 for an unknown id', async () => {
    await add(server('edge'))
    const res = await send('PUT', '/entries/1', { entry: server('edge', 9), enabled: false }, await live())
    expect(res.status).toBe(200)
    expect(res.body.revision.message).toBe('Disable listener edge')
    expect((await call('/config')).body.rendered_yaml).not.toContain('# managed: 1')
    expect((await send('PUT', '/entries/7', { entry: server('x') }, await live())).status).toBe(404)
  })

  it('treats an unchanged replace as unchanged', async () => {
    await add(server('edge'))
    const res = await send('PUT', '/entries/1', { entry: server('edge') }, await live())
    expect(res.status).toBe(200)
    expect(res.body.outcome).toBe('unchanged')
  })

  it('moves and deletes', async () => {
    await add(server('a', 1))
    await add(server('b', 2))
    expect((await send('POST', '/entries/2/move', { position: 0 }, await live())).status).toBe(200)
    expect((await rows()).filter((r) => r.source === 'panel').map((r) => r.id)).toEqual([2, 1])
    expect((await send('POST', '/entries/2/move', { position: 2 }, await live())).status).toBe(422)
    const del = await send('DELETE', '/entries/2', { message: 'bye' }, await live())
    expect(del.status).toBe(200)
    expect(del.body.revision.message).toBe('bye')
    expect((await send('DELETE', '/entries/2', undefined, await live())).status).toBe(404)
    expect((await send('DELETE', '/entries/1', undefined, await live())).body.revision.message).toBe('Delete listener a')
  })

  it('checks an entry with a name clash or an unknown protocol', async () => {
    await add(server('edge'))
    const ok = await send('POST', '/entries/check', { entry: server('fresh', 3) }, null)
    expect(ok.body).toMatchObject({ ok: true, problems: [] })
    const clash = await send('POST', '/entries/check', { entry: server('edge', 3) }, null)
    expect(clash.body.ok).toBe(false)
    expect(clash.body.problems[0].message).toContain("the panel's listener `edge`")
    // Editing the row itself is not a clash.
    expect((await send('POST', '/entries/check', { entry: server('edge'), id: 1 }, null)).body.ok).toBe(true)
    const bad = await send('POST', '/entries/check', { entry: { address: 'x:1', protocol: { type: 'sock' } } }, null)
    expect(bad.body.ok).toBe(false)
  })
})

describe('mock hub entries: shared revisions', () => {
  it('keeps the rows when the editor applies, and restores them with a revision', async () => {
    await add(server('edge'))
    const cfg = await call('/config')
    const put = await send('PUT', '/config', { custom_yaml: '- address: 0.0.0.0:5\n  protocol: {type: socks}\n  name: other\n' }, cfg.headers.get('ETag'))
    expect(put.status).toBe(200)
    expect((await call('/config')).body.managed).toHaveLength(1)
    const first = (await call('/config/revisions')).body.find((r: any) => r.message === 'Add listener edge')
    await send('DELETE', '/entries/1', undefined, await live())
    expect((await call('/config')).body.managed).toHaveLength(0)
    const restored = await send('POST', `/config/revisions/${first.id}/restore`, undefined, await live())
    expect(restored.status).toBe(200)
    expect((await call('/config')).body.managed).toHaveLength(1)
  })
})

describe('mock hub entries: adopt and to-yaml', () => {
  const two = '# first\n- address: 0.0.0.0:1\n  protocol:\n    type: socks\n  name: one\n# second\n- address: 0.0.0.0:2\n  protocol:\n    type: socks\n  name: two\n'

  async function seed() {
    const cfg = await call('/config')
    await send('PUT', '/config', { custom_yaml: two }, cfg.headers.get('ETag'))
  }

  it('adopt removes the item text and keeps the other item', async () => {
    await seed()
    const res = await send('POST', '/entries/adopt', { index: 0 }, await live())
    expect(res.status).toBe(200)
    expect(res.body.revision.message).toBe('Adopt listener one')
    const cfg = (await call('/config')).body
    expect(cfg.custom_yaml).not.toContain('name: one')
    expect(cfg.custom_yaml).toContain('# second\n- address: 0.0.0.0:2')
    expect(cfg.managed).toEqual([expect.objectContaining({ id: 1, enabled: true, entry: expect.objectContaining({ name: 'one' }) })])
  })

  it('adopt renames global_limits to global_settings, keeping its values', async () => {
    const cfg = await call('/config')
    await send('PUT', '/config', { custom_yaml: '# limits\n- global_limits:\n    max_connections: 7\n' }, cfg.headers.get('ETag'))
    expect((await rows()).find((r) => r.source === 'custom')?.kind).toBe('global_settings')
    const res = await send('POST', '/entries/adopt', { index: 0 }, await live())
    expect(res.status).toBe(200)
    expect(res.body.revision.message).toBe('Adopt global settings, renaming global_limits to global_settings')
    const after = (await call('/config')).body
    expect(after.custom_yaml).not.toContain('global_limits')
    expect(after.managed).toEqual([expect.objectContaining({ entry: { global_settings: { max_connections: 7 } } })])
  })

  it('adopt refuses an unknown index with 422', async () => {
    await seed()
    expect((await send('POST', '/entries/adopt', { index: 5 }, await live())).status).toBe(422)
  })

  it('to-yaml appends the entry to the custom text', async () => {
    await add(server('edge'))
    const res = await send('POST', '/entries/1/to-yaml', { message: 'to text' }, await live())
    expect(res.status).toBe(200)
    expect(res.body.revision.message).toBe('to text')
    const cfg = (await call('/config')).body
    expect(cfg.managed).toHaveLength(0)
    expect(cfg.custom_yaml).toMatch(/- address: 0\.0\.0\.0:8000[\s\S]*name: edge\n$/)
  })

  it('to-yaml refuses a disabled row', async () => {
    await add(server('edge'))
    await send('PUT', '/entries/1', { entry: server('edge'), enabled: false }, await live())
    const res = await send('POST', '/entries/1/to-yaml', undefined, await live())
    expect(res.status).toBe(422)
    expect(res.body.message).toContain('disabled')
  })
})

describe('mock hub generators', () => {
  const gen = (kind: string, body?: unknown) =>
    call(`/generate/${kind}`, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })
  const b64url = (n: number) => new RegExp(`^[A-Za-z0-9_-]{${Math.ceil((n * 4) / 3)}}$`)

  it('makes well-formed keypairs, ids and passwords', async () => {
    const reality = (await gen('reality-keypair')).body
    expect(reality.private_key).toMatch(b64url(32))
    expect(reality.public_key).toMatch(b64url(32))
    expect(reality.private_key).toHaveLength(43)
    const ml = (await gen('reality-mldsa65-keypair')).body
    expect(ml.private_key).toMatch(b64url(32))
    expect(ml.public_key).toMatch(b64url(1952))
    const wg = (await gen('wireguard-keypair')).body
    expect(atob(wg.private_key)).toHaveLength(32)
    expect(atob(wg.public_key)).toHaveLength(32)
    expect((await gen('uuid')).body.uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect((await gen('short-id')).body.short_id).toMatch(/^[0-9a-f]{16}$/)
    const enc = (await gen('vless-encryption')).body
    expect(enc.encryption).toMatch(/^mlkem768x25519plus\./)
    expect(enc.decryption).toMatch(/^mlkem768x25519plus\./)
  })

  it('makes an AmneziaWG set the forms accept, per version', async () => {
    for (const version of [undefined, '2.0', '3.1'] as const) {
      const res = await gen('amnezia-params', version ? { version } : undefined)
      expect(res.status).toBe(200)
      const block = (res.body as unknown as { amnezia: Record<string, unknown> }).amnezia
      expect(amneziaRules(block, 'a')).toEqual([])
      expect(amneziaWarnings(block, true)).toEqual([])
      expect(amneziaVersion(block)).toBe(version ?? '2.0')
    }
    expect((await gen('amnezia-params', { version: '1.0' })).status).toBe(422)
  })

  it('derives a Reality public key and refuses malformed private keys', async () => {
    const ok = await gen('reality-public-key', { private_key: 'A'.repeat(43) })
    expect(ok.status).toBe(200)
    expect(ok.body.public_key).toMatch(b64url(32))
    expect(ok.body.public_key).toHaveLength(43)
    // Any key the keypair route makes derives: 32 bytes end on one of 16 characters, not 4.
    for (const private_key of ['8', 'c', 'E', '4'].map((tail) => `${'A'.repeat(42)}${tail}`)) {
      expect((await gen('reality-public-key', { private_key })).status).toBe(200)
    }
    for (const private_key of ['not base64!', 'AAAA', 'A'.repeat(44), `${'A'.repeat(42)}B`, '']) {
      const bad = await gen('reality-public-key', { private_key })
      expect(bad.status).toBe(422)
      expect(JSON.stringify(bad.body)).not.toContain('not base64')
    }
    expect((await gen('reality-public-key', {})).status).toBe(422)
  })

  it('sizes the ss2022 password for its cipher and refuses others', async () => {
    const small = await gen('ss2022-password', { cipher: '2022-blake3-aes-128-gcm' })
    expect(atob(small.body.password)).toHaveLength(16)
    const big = await gen('ss2022-password', { cipher: '2022-blake3-chacha20-poly1305' })
    expect(atob(big.body.password)).toHaveLength(32)
    expect((await gen('ss2022-password', { cipher: 'aes-256-gcm' })).status).toBe(422)
    expect((await gen('ss2022-password')).status).toBe(422)
  })

  it('validates vless-encryption options', async () => {
    expect((await gen('vless-encryption', { mode: 'native', rtt: '0rtt', lifetime: '600s' })).status).toBe(200)
    expect((await gen('vless-encryption', { mode: 'weird' })).status).toBe(422)
    expect((await gen('vless-encryption', { rtt: '2rtt' })).status).toBe(422)
    expect((await gen('vless-encryption', { auth: ['rsa'] })).status).toBe(422)
    expect((await gen('vless-encryption', { rtt: '1rtt', lifetime: '600s' })).status).toBe(422)
    expect((await gen('vless-encryption', { rtt: '1rtt', lifetime: '0s' })).status).toBe(200)
  })

  it("reads an ACME directory's terms of service", async () => {
    const ok = await gen('acme-terms', { directory_url: 'https://acme-v02.api.letsencrypt.org/directory' })
    expect(ok.status).toBe(200)
    expect(ok.body.terms_of_service).toMatch(/^https:\/\/letsencrypt\.org\/documents\/LE-SA-.+\.pdf$/)
    expect(ok.headers.get('Cache-Control')).toBe('no-store')
    const http = await gen('acme-terms', { directory_url: 'http://acme.example/directory' })
    expect(http.status).toBe(422)
    expect(http.body.message).toBe('the ACME directory URL must be https: http://acme.example/directory')
    expect((await gen('acme-terms', {})).status).toBe(422)
    const down = await gen('acme-terms', { directory_url: 'https://unreachable.example' })
    expect(down.status).toBe(502)
    expect(down.body.message).toMatch(/^couldn't connect to unreachable\.example/)
    const bad = await gen('acme-terms', { directory_url: 'https://bad-terms.example/directory' })
    expect(bad.status).toBe(502)
    expect(bad.body.message).toBe("the ACME directory's termsOfService isn't an https URL")
  })

  it('answers 404 for an unknown kind and sets no-store', async () => {
    expect((await gen('nope')).status).toBe(404)
    expect((await gen('uuid')).headers.get('Cache-Control')).toBe('no-store')
  })
})

describe('mock hub entries: review fixes', () => {
  const dashOnly = '# about it\n# more\n-\n  address: 0.0.0.0:1\n  protocol:\n    type: socks\n  name: x\n# other\n- address: 0.0.0.0:2\n  protocol:\n    type: socks\n  name: y\n'
  async function seed(text: string) {
    const cfg = await call('/config')
    const res = await send('PUT', '/config', { custom_yaml: text }, cfg.headers.get('ETag'))
    expect(res.status).toBe(200)
  }

  it('answers 428 without If-Match on every mutating entries route', async () => {
    await add(server('edge'))
    for (const [method, path] of [
      ['POST', '/entries'], ['PUT', '/entries/1'], ['DELETE', '/entries/1'],
      ['POST', '/entries/1/move'], ['POST', '/entries/adopt'], ['POST', '/entries/1/to-yaml'],
    ]) {
      expect((await send(method, path, { entry: server('q'), position: 0, index: 0 }, null)).status).toBe(428)
    }
  })

  it('answers 423 on an entries route while the file has drifted', async () => {
    await seed('# mock: drift\n- address: 0.0.0.0:1\n  protocol: {type: socks}\n')
    await call('/config') // the next GET reports the drift
    const res = await add(server('edge'))
    expect(res.status).toBe(423)
  })

  it('adopts a dash-only item from its dash line with the comment block above', async () => {
    await seed(dashOnly)
    const res = await send('POST', '/entries/adopt', { index: 0 }, await live())
    expect(res.status).toBe(200)
    const cfg = (await call('/config')).body
    expect(cfg.custom_yaml).toBe('# other\n- address: 0.0.0.0:2\n  protocol:\n    type: socks\n  name: y\n')
    expect(cfg.managed[0].entry.name).toBe('x')
  })

  it('reports a dash-only item as line of the dash', async () => {
    await seed(dashOnly)
    expect((await rows()).find((r) => r.source === 'custom')).toMatchObject({ index: 0, name: 'x' })
  })

  it('adopt errors use the hub body shape', async () => {
    await seed('- just a string\n')
    const bad = await send('POST', '/entries/adopt', { index: 0 }, await live())
    expect(bad.status).toBe(422)
    expect(bad.body.message).toBe('Invalid configuration')
    expect(bad.body.problems[0]).toMatchObject({ source: 'rules', line: 1, entry: 0 })
    expect(bad.body.problems[0].message).toContain("Custom entry 0 can't be adopted")
    const gone = await send('POST', '/entries/adopt', { index: 4 }, await live())
    expect(gone.body).toEqual({
      message: 'Invalid configuration',
      problems: [{ source: 'rules', line: null, entry: null, message: 'There is no custom entry 4' }],
    })
  })

  it('adopt then to-yaml round-trips the entry', async () => {
    await seed(dashOnly)
    const before = (await rows()).find((r) => r.source === 'custom')!.entry
    await send('POST', '/entries/adopt', { index: 0 }, await live())
    await send('POST', '/entries/1/to-yaml', undefined, await live())
    const custom = (await rows()).filter((r) => r.source === 'custom')
    expect(custom.map((r) => r.name)).toEqual(['y', 'x'])
    expect(custom[1].entry).toEqual(before)
  })

  it('reports custom-against-custom and custom-against-main clashes in the hub 422', async () => {
    const cfg = await call('/config')
    const res = await send('PUT', '/config', { custom_yaml: '- name: a\n- name: a\n' }, cfg.headers.get('ETag'))
    expect(res.status).toBe(422)
    expect(res.body.problems[0]).toMatchObject({ source: 'rules', line: 2, message: 'name `a` is already defined by the custom entry at line 1' })
  })

  it('check reports a clash with a custom entry, on the custom line', async () => {
    await seed('- name: taken\n  address: 0.0.0.0:1\n  protocol: {type: socks}\n')
    const res = await send('POST', '/entries/check', { entry: server('taken', 3) }, null)
    expect(res.body.ok).toBe(false)
    expect(res.body.problems[0]).toMatchObject({ source: 'rules', line: 1, message: "name `taken` is already defined by the panel's listener `taken`" })
  })
})

describe('mock hub config/reload', () => {
  const reload = (ifMatch: string | null) => send('POST', '/config/reload', undefined, ifMatch)

  it('needs If-Match, refuses a stale one, and makes no revision', async () => {
    expect((await reload(null)).status).toBe(428)
    expect((await add(server('edge'))).status).toBe(200)
    expect((await reload('"0"')).status).toBe(412)
    const before = (await call('/config/revisions')).body.length
    const res = await reload(await live())
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ outcome: 'applied', revision: { id: 1, message: 'Add listener edge' }, problems: [], shoes_message: null })
    expect((await call('/config/revisions')).body).toHaveLength(before)
    expect(await live()).toBe('"1"')
  })

  it('reloads with no live revision yet', async () => {
    const res = await reload('"0"')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ outcome: 'applied', revision: null })
  })

  it('refuses while the file drifted', async () => {
    const cfg = await call('/config')
    await send('PUT', '/config', { custom_yaml: '# mock: drift\n' }, cfg.headers.get('ETag'))
    await call('/config')
    expect((await reload(await live())).status).toBe(423)
  })
})
