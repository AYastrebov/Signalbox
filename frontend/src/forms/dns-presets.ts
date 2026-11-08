// Stage 4's DNS group presets (specs/27-protocol-forms.md, "Stage 4", Presets): complete
// `dns_group` entries for the Add DNS group dialog. Each server is DNS over HTTPS on the
// resolver's own IP address, so no bootstrap is needed (a hostname would need another resolver,
// src/config/types/dns.rs:38 at v0.3.7). shoes takes the URL's path as the DoH path and the host
// as the TLS name (src/dns/parsed.rs:176-250); all three resolvers' certificates carry their IP
// and answer RFC 8484 queries at /dns-query (checked by hand, 2026-11). Each satisfies
// dnsGroupRules and the schema (dns-presets.spec.ts).
import { freeName } from './presets'

type Obj = Record<string, unknown>

export interface DnsPreset {
  id: string
  titleKey: string
  /** A short line under the title in the dialog (an i18n key). */
  noteKey?: string
  /** The entry, named after the preset, or with `-2`, `-3`, … when a DNS group has the name. */
  build(existingGroups: string[]): Obj
}

const CLOUDFLARE = 'https://1.1.1.1/dns-query'

const group = (name: string, existing: string[], rest: Obj): Obj => ({ dns_group: freeName(name, existing), ...rest })

export const DNS_PRESETS: DnsPreset[] = [
  {
    id: 'cloudflare',
    titleKey: 'routing.dnsPreset.cloudflare',
    noteKey: 'routing.dnsPreset.cloudflareNote',
    build: (existing) => group('cloudflare', existing, { dns_servers: [CLOUDFLARE] }),
  },
  {
    id: 'google',
    titleKey: 'routing.dnsPreset.google',
    noteKey: 'routing.dnsPreset.googleNote',
    build: (existing) => group('google', existing, { dns_servers: ['https://8.8.8.8/dns-query'] }),
  },
  {
    id: 'quad9',
    titleKey: 'routing.dnsPreset.quad9',
    noteKey: 'routing.dnsPreset.quad9Note',
    build: (existing) => group('quad9', existing, { dns_servers: ['https://9.9.9.9/dns-query'] }),
  },
  {
    // shoes' fake IP defaults: 198.18.0.0/15, 65536 entries (src/dns/fake_ip/options.rs:6-63).
    id: 'fake-ip-tun',
    titleKey: 'routing.dnsPreset.fakeIpTun',
    noteKey: 'routing.dnsPreset.fakeIpTunNote',
    build: (existing) => group('fake-ip', existing, { fake_ip: true, dns_servers: [CLOUDFLARE] }),
  },
]

export const dnsPresetById = (id: string) => DNS_PRESETS.find((p) => p.id === id)
