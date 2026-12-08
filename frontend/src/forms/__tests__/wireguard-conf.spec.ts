import { describe, expect, it } from 'vitest'
import { splitGuard } from '../guard'
import { AMNEZIAWG_LIMITS } from '../presets'
import { fieldRules } from '../rules'
import { ConfError, importClient, importServer, nameFromFile } from '../wireguard-conf'
import { CLIENT_CONF, key, LAPTOP, PHONE, PSK, SERVER_CONF, SERVER_KEY, SERVER_PUBLIC } from './wireguard-confs'

type Obj = Record<string, any>

const ctx = {
  usedPorts: [],
  existingNames: [] as string[],
  publicOf: async (k: string) => ({ [PHONE.private]: PHONE.public, [LAPTOP.private]: LAPTOP.public })[k] ?? 'nobody',
}
const server = (text: string, ...clients: Array<[string, string]>) =>
  importServer([{ name: 'wg0.conf', text }, ...clients.map(([name, t]) => ({ name, text: t }))], ctx)
const problem = async (run: () => unknown) => {
  try {
    await run()
  } catch (e) {
    expect(e).toBeInstanceOf(ConfError)
    const { key: k, params, file } = e as ConfError
    return { key: k, params, file }
  }
  throw new Error('imported')
}

const AMNEZIA = { jc: 4, jmin: 40, jmax: 70, s1: 86, s2: 12, s3: 33, s4: 9, h1: '1755269708-1755270708', h2: 2101520157, h3: 1829552136, h4: 2016351429, i1: '<b 0xc700000001><r 16><t>' }

describe('a server', () => {
  it('becomes a listener its clients keep working with', async () => {
    const { entry, clients, notes } = await server(SERVER_CONF)
    expect(entry).toEqual({
      name: 'amneziawg',
      address: '0.0.0.0:51820',
      protocol: {
        type: 'wireguard',
        wireguard_name: 'amneziawg',
        private_key: SERVER_KEY,
        // With room for more clients.
        addresses: ['10.13.13.1/24', 'fdcc:ad94:bacf:61a3::1/128'],
        mtu: 1420,
        amnezia: AMNEZIA,
        resource_limits: AMNEZIAWG_LIMITS,
        peers: [
          { public_key: PHONE.public, pre_shared_key: PSK, allowed_ips: ['10.13.13.2/32', 'fdcc:ad94:bacf:61a3::2/128'] },
          { public_key: LAPTOP.public, allowed_ips: ['10.13.13.3/32'], persistent_keepalive: 25 },
        ],
      },
      sniff: true,
      rules: expect.any(Array),
    })
    expect(splitGuard(entry.rules)).toEqual({
      guard: 'local',
      rest: ['allow-all-direct'],
      resolver: { masks: ['10.13.13.1:53', '[fdcc:ad94:bacf:61a3::1]:53'], action: 'allow', override_address: '1.1.1.1:53' },
    })
    expect(fieldRules(entry)).toEqual([])
    expect(clients).toEqual([
      { public_key: PHONE.public, name: 'phone' },
      { public_key: LAPTOP.public, name: 'peer2' },
    ])
    expect(notes).toEqual([
      { key: 'serverPort', params: { port: 51820 } },
      { key: 'leftOut', params: { keys: 'PostUp, PostDown' } },
    ])
  })

  it("with a client's own file takes the port it connects to, and its key", async () => {
    const { entry, clients, notes } = await server(SERVER_CONF, ['peer_phone.conf', CLIENT_CONF])
    expect(entry.address).toBe('0.0.0.0:443')
    expect(clients[0]).toEqual({ public_key: PHONE.public, name: 'phone', private_key: PHONE.private })
    expect(clients[1]).not.toHaveProperty('private_key')
    expect(notes[0]).toEqual({ key: 'server', params: { port: 443 } })
  })

  it('names a client after its file when the server names it nowhere, and passes over a stranger', async () => {
    const bare = SERVER_CONF.replace('# peer_phone\n', '')
    const stranger = CLIENT_CONF.replace(PHONE.private, key(9))
    const { clients, notes } = await server(bare, ['peer_mobile.conf', CLIENT_CONF], ['other.conf', stranger])
    expect(clients[0].name).toBe('mobile')
    expect(notes).toContainEqual({ key: 'strangers', params: { files: 'other.conf' } })
    // Nobody to remember it as: the hub lists it by its key.
    expect((await server(bare)).clients).toEqual([{ public_key: LAPTOP.public, name: 'peer2' }])
  })

  it('answers DNS in the tunnel unless its clients ask elsewhere', async () => {
    const dns = async (line: string) => splitGuard((await server(SERVER_CONF, ['p.conf', CLIENT_CONF.replace('DNS = 10.13.13.1', line)])).entry.rules).resolver
    expect(await dns('DNS = 10.13.13.1')).toBeDefined()
    expect(await dns('DNS = 9.9.9.9, 10.13.13.1')).toBeDefined()
    expect(await dns('DNS = 9.9.9.9')).toBeUndefined()
  })

  it('may be plain WireGuard, with its own network and MTU', async () => {
    const { entry, notes } = await server(`[Interface]
Address = 192.168.9.1/28
PrivateKey=${SERVER_KEY}
MTU = 1380
Jc = 0
H1 = 1

[Peer]
PublicKey=${PHONE.public}
PresharedKey = ${btoa('\0'.repeat(32))}
AllowedIPs=192.168.9.2/32, 10.50.0.0/16
PersistentKeepalive = off`)
    const p = entry.protocol as Obj
    expect(entry.name).toBe('wireguard')
    // It names no port.
    expect(entry.address).toBe('0.0.0.0:20000')
    expect(p).not.toHaveProperty('amnezia')
    expect(p.mtu).toBe(1380)
    expect(p.addresses).toEqual(['192.168.9.1/28'])
    expect(p.peers).toEqual([{ public_key: PHONE.public, allowed_ips: ['192.168.9.2/32', '10.50.0.0/16'] }])
    expect(notes.map((n) => n.key)).toEqual(['serverPort', 'networks'])
  })

  it('keeps an address whose clients are not around it, one of each family, and an MTU shoes takes', async () => {
    const { entry, notes } = await server(`[Interface]
Address = 10.0.0.1
Address = 10.1.0.1/24, fd00::1/64
PrivateKey = ${SERVER_KEY}
ListenPort = 5000
MTU = 1500
[Peer]
PublicKey = ${PHONE.public}
AllowedIPs = 10.9.0.2`)
    const p = entry.protocol as Obj
    expect(p.addresses).toEqual(['10.0.0.1/32', 'fd00::1/64'])
    expect(p.mtu).toBe(1420)
    expect(p.peers[0].allowed_ips).toEqual(['10.9.0.2/32'])
    expect(notes.at(-1)).toEqual({ key: 'leftOut', params: { keys: 'MTU, Address 10.1.0.1/24' } })
  })

  it('may have no client yet, and a name of its own when others have it', async () => {
    const { entry } = await importServer([{ name: '', text: SERVER_CONF.split('[Peer]')[0] }], { ...ctx, existingNames: ['amneziawg'] })
    expect(entry.name).toBe('amneziawg-2')
    expect((entry.protocol as Obj).peers).toEqual([])
  })

  it.each([
    ['[Peer]\n# peer_phone', 'phone'],
    ['# Client: phone (b1e0)\n[Peer]', 'phone'],
    ['### Client phone\n[Peer]', 'phone'],
    ['### end tablet ###\n### begin phone ###\n[Peer]', 'phone'],
    ['[Peer]\n# friendly_name=phone', 'phone'],
    ['#_Name = phone\n[Peer]', 'phone'],
    ['# My phone\n[Peer]', 'My phone'],
    ['# The clients\n\n[Peer]', undefined],
    ['[Peer]\n# PresharedKey = x\n#', undefined],
    [`[Peer]\n# ${'x'.repeat(99)}`, 'x'.repeat(64)],
  ])('names a client as its tool does: %j', async (head, name) => {
    const { clients } = await server(`[Interface]\nPrivateKey = ${SERVER_KEY}\nListenPort = 1\n${head}\nPublicKey = ${PHONE.public}\nAllowedIPs = 10.0.0.2/32`)
    expect(clients[0]?.name).toBe(name)
  })
})

describe('a client', () => {
  it("becomes an exit's server", () => {
    const { client, notes } = importClient({ name: 'peer_phone.conf', text: `﻿${CLIENT_CONF.replaceAll('\n', '\r\n')}` })
    expect(client).toEqual({
      address: 'vpn.example.com:443',
      protocol: {
        type: 'wireguard',
        private_key: PHONE.private,
        public_key: SERVER_PUBLIC,
        pre_shared_key: PSK,
        addresses: ['10.13.13.2/32'],
        allowed_ips: ['0.0.0.0/0', '::/0'],
        amnezia: AMNEZIA,
      },
    })
    expect(notes).toEqual([{ key: 'leftOut', params: { keys: 'DNS' } }])
  })

  it('brings version 3 values, however they are spelled', () => {
    const v3 = `[interface]
privatekey = ${PHONE.private}
address = 10.0.0.2/32
listenport = 5
headerprotectionkey = ${key(8)} # both ends
RekeyAfterTime = 100-140
RandomTrailers = on
DisableCookies = off
S1 = 14
S2 = 14
S3 = 14
S4 = 14
mtu = 1280
[PEER]
publickey = ${SERVER_PUBLIC}
endpoint = [2001:db8::1]:51820
persistentkeepalive = 20-30`
    const { client, notes } = importClient({ name: '', text: v3 })
    const { protocol, address } = client as Obj
    expect(address).toBe('[2001:db8::1]:51820')
    expect(protocol.amnezia).toEqual({ header_protection_key: key(8), rekey_after_time: '100-140', random_trailers: true, s1: 14, s2: 14, s3: 14, s4: 14 })
    expect(protocol.persistent_keepalive).toBe(20)
    expect(protocol.mtu).toBe(1280)
    // shoes' default, everything.
    expect(protocol).not.toHaveProperty('allowed_ips')
    expect(notes).toEqual([])
  })

  it('names an exit after its file', () => {
    expect(nameFromFile('peer_phone.conf')).toBe('phone')
    expect(nameFromFile('nl.wg.conf')).toBe('nl.wg')
    expect(nameFromFile('peer_.conf')).toBe('peer_')
    expect(nameFromFile('')).toBe('')
  })
})

describe('what is refused', () => {
  const client = (text: string) => importClient({ name: 'a.conf', text })
  it('is said without a value of the file', async () => {
    for (const [text, expected, params] of [
      ['', 'notConf', {}],
      ['vpn://AAAAAA', 'notConf', {}],
      ['{"a": 1}', 'notConf', {}],
      ['[Interface]\nPrivateKey', 'line', { line: 2 }],
      [`${CLIENT_CONF}\n[Other]\n`, 'line', { line: 26 }],
      [`${CLIENT_CONF}\n[Interface]\n`, 'twoInterfaces', { line: 26 }],
      [CLIENT_CONF.replace('Jc = 4', 'Jc = four'), 'value', { key: 'Jc', line: 6 }],
      [CLIENT_CONF.replace('Jc = 4', 'Jc = 70000'), 'value', { key: 'Jc', line: 6 }],
      [CLIENT_CONF.replace('H2 = 2101520157', 'H2 = 9-5'), 'value', { key: 'H2', line: 14 }],
      [CLIENT_CONF.replace('Jc = 4', 'RandomTrailers = maybe'), 'value', { key: 'RandomTrailers', line: 6 }],
      [CLIENT_CONF.replace('vpn.example.com:443', 'vpn.example.com'), 'value', { key: 'Endpoint', line: 23 }],
      [CLIENT_CONF.replace(PHONE.private, '<private key>'), 'value', { key: 'PrivateKey', line: 3 }],
      [CLIENT_CONF.replace(/PrivateKey.*/, ''), 'noPrivateKey', {}],
      [CLIENT_CONF.replace(`PublicKey = ${SERVER_PUBLIC}`, ''), 'noPublicKey', { line: 20 }],
      [CLIENT_CONF.split('[Peer]')[0], 'noPeer', {}],
      [`${CLIENT_CONF}\n[Peer]\nEndpoint = b:2`, 'severalServers', {}],
      [SERVER_CONF, 'isServer', {}],
    ] as const) {
      expect(await problem(() => client(text)), `${expected} ${JSON.stringify(params)}`).toEqual({ key: expected, params, file: '' })
    }
  })

  it('is AmneziaWG 1.x, by name, for either end', async () => {
    const old = (text: string) => text.replace('I2 =', 'J1 = <b 0xff>\nItime = 60')
    const expected = { key: 'version1', params: { keys: 'J1, Itime' }, file: '' }
    expect(await problem(() => client(old(CLIENT_CONF)))).toEqual(expected)
    expect(await problem(() => server(old(SERVER_CONF)))).toEqual(expected)
    // Its other values are 2.0's too, without the ranges and S3 and S4.
    const early = CLIENT_CONF.replace(/S[34] = .*\n/g, '').replace('-1755270708', '')
    expect((client(early).client as Obj).protocol.amnezia.h1).toBe(1755269708)
  })

  it("is a client's file alone, or two servers, and names the bad one of several", async () => {
    expect(await problem(() => server(CLIENT_CONF))).toEqual({ key: 'isClient', params: {}, file: '' })
    expect(await problem(() => server(SERVER_CONF, ['b.conf', SERVER_CONF]))).toMatchObject({ key: 'twoServers', file: '' })
    expect(await problem(() => server(SERVER_CONF, ['b.conf', 'junk']))).toEqual({ key: 'notConf', params: {}, file: 'b.conf' })
  })
})
