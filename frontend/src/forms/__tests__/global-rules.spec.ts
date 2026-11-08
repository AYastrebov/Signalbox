import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import en from '../../i18n/locales/en/forms.json'
import ru from '../../i18n/locales/ru/forms.json'
import { cacheFileRules, globalLimitsRules } from '../global-rules'
import type { FieldProblem } from '../rules'

type E = Record<string, unknown>
const show = (ps: FieldProblem[]) => ps.map((p) => `${p.path}:${p.messageKey}`)
const g = (key: string) => `forms.problem.global.${key}`
const MiB = 1024 * 1024

describe('globalLimitsRules', () => {
  const keys = (limits: unknown) => show(globalLimitsRules({ global_settings: limits }))

  it('no limits, empty limits and sound values pass (global.rs:124-132)', () => {
    expect(keys(null)).toEqual([])
    expect(keys({})).toEqual([])
    expect(keys({ max_connections: 1000, max_streams_per_connection: 65535, quic_receive_window: 64 * MiB, reload_grace_secs: 0, max_udp_destinations: null })).toEqual([])
  })

  it('"global_settings.<name> must be in 1..=<max>; omit it for unlimited": 0 is refused (global.rs:83-110 at v0.3.7)', () => {
    expect(keys({ max_connections: 0 })).toEqual([`global_settings.max_connections:${g('unlimited')}`])
    expect(keys({ quic_memory_bytes: 0 })).toEqual([`global_settings.quic_memory_bytes:${g('unlimited')}`])
    expect(keys({ max_streams_per_connection: 65536 })).toEqual([`global_settings.max_streams_per_connection:${g('range')}`])
  })

  it('"global_settings.<name> must be in <min>..=<max>" for the QUIC sizes (global.rs:111-144)', () => {
    const p = globalLimitsRules({ global_settings: { quic_stream_window: 1024 } })
    expect(show(p)).toEqual([`global_settings.quic_stream_window:${g('range')}`])
    expect(p[0].params).toEqual({ min: 16384, max: 64 * MiB })
    expect(keys({ quic_dns_memory_bytes: 2 * 1024 * MiB })).toEqual([`global_settings.quic_dns_memory_bytes:${g('range')}`])
    expect(keys({ quic_socket_buffer: 16 * MiB })).toEqual([])
  })

  it('"global_settings.reload_grace_secs must be at most 86400" (global.rs:145-150)', () => {
    expect(keys({ reload_grace_secs: 86401 })).toEqual([`global_settings.reload_grace_secs:${g('range')}`])
  })

  it('reads an entry written global_limits, the old name, under the form\'s global_settings paths', () => {
    // shoes 0.3.7 says "global_settings.max_connections must be in 1..=…" under either name.
    expect(show(globalLimitsRules({ global_limits: { max_connections: 0 } }))).toEqual([`global_settings.max_connections:${g('unlimited')}`])
    expect(globalLimitsRules({ global_limits: null })).toEqual([])
  })
})

describe('cacheFileRules', () => {
  const dnsGroups = (state_file: string) => new Map<string, E>([['fake', { dns_group: 'fake', fake_ip: { state_file }, dns_servers: 'udp://1.1.1.1' }]])
  const keys = (path: unknown, groups = new Map<string, E>(), configDir = '/etc/shoes-admin') => show(cacheFileRules({ cache_file_path: path }, { dnsGroups: groups, configDir }))

  it('a file in the data dir passes', () => {
    expect(keys('/var/lib/shoes-admin/selections.json')).toEqual([])
  })

  it('"cache_file_path must name a nonempty file; the .lock suffix is reserved" (config/types/clash_api.rs:150-160)', () => {
    expect(keys('')).toEqual([`cache_file_path:${g('cacheName')}`])
    expect(keys('/var/lib/shoes-admin/')).toEqual([`cache_file_path:${g('cacheName')}`])
    expect(keys('/var/lib/sel.json.lock')).toEqual(['cache_file_path:forms.problem.lockSuffix'])
  })

  it('"controller/cache/fake-IP paths or ownership locks overlap" (control/validation.rs:8-27), relative paths from the config dir', () => {
    expect(keys('/var/lib/shoes-admin/fake.json', dnsGroups('/var/lib/shoes-admin/fake.json'))).toEqual([`cache_file_path:${g('cacheOverlap')}`])
    expect(keys('./state/../fake.json', dnsGroups('/etc/shoes-admin/fake.json'))).toEqual([`cache_file_path:${g('cacheOverlap')}`])
    expect(keys('fake.json', dnsGroups('fake.json'), '/etc/shoes-admin')).toEqual([`cache_file_path:${g('cacheOverlap')}`])
    expect(keys('/var/lib/shoes-admin/selections.json', dnsGroups('/var/lib/shoes-admin/fake.json'))).toEqual([])
  })
})

describe('global problem messages', () => {
  it('every key the global rules emit has English and Russian text', () => {
    // A variable keeps Vite from rewriting the URL into an asset path.
    const file = '../global-rules.ts'
    const src = readFileSync(new URL(file, import.meta.url), 'utf8')
    const ids = [...src.matchAll(/msg\('((?:global\.)?[A-Za-z0-9]+)'\)/g)].map((m) => m[1])
    expect(ids.length).toBeGreaterThan(4)
    for (const [code, messages] of [['en', en], ['ru', ru]] as const) {
      for (const id of ids) {
        const value = id.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], messages.forms.problem)
        expect(value, `${code}: forms.problem.${id}`).toBeTruthy()
      }
    }
  })
})
