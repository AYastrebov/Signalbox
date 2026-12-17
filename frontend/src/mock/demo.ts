// The config the mock hub starts with under `npm run dev`: enough of everything the pages show.
// Addresses are documentation ones, and no key works anywhere. Tests start from an empty hub.
type Obj = Record<string, unknown>

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const KEY = 'LxYAM_MeghcaVsB7mJFVPSFDKuXurwaRyOt8B0fTLCw'
const WG = { private_key: btoa('0123456789abcdef0123456789abcdef'), public_key: btoa('fedcba9876543210fedcba9876543210') }

const reality = (n: number): Obj => ({ address: `203.0.113.${n}:443`, protocol: { type: 'reality', public_key: KEY, short_id: '0123456789abcdef', sni_hostname: 'www.example.com', vision: true, protocol: { type: 'vless', user_id: uuid(n) } } })
const exit = (name: string, server: Obj): Obj => ({ client_group: name, client_chains: [{ chain: [{ name: `${name}-1`, ...server }] }] })
const through = (...names: string[]): Obj[] => names.map((n) => ({ chain: [n] }))
const all = (client_chain: string): Obj => ({ masks: '0.0.0.0/0', action: 'allow', client_chain })
const tls = { cert: '/etc/signalbox/tls/fullchain.pem', key: '/etc/signalbox/tls/privkey.pem' }

export const demoEntries = (): Obj[] => [
  exit('hk', reality(7)),
  exit('eu', { address: 'eu.example.net:8443', protocol: { type: 'hysteria2', password: uuid(8) } }),
  exit('home', { address: '198.51.100.20:51820', protocol: { type: 'wireguard', ...WG, addresses: ['10.20.0.2/32'] } }),
  exit('spare', { address: '203.0.113.30:1080', protocol: { type: 'socks' } }),
  // Servers of its own, one of them without a name.
  { client_group: 'asia', client_chains: [{ chain: [{ name: 'jp-tuic', address: 'jp.example.net:443', protocol: { type: 'tuic', uuid: uuid(9), password: 'example' } }] }, { chain: [reality(21)] }] },
  { client_group: 'auto', type: 'url-test', url: 'https://www.gstatic.com/generate_204', client_chains: [...through('eu', 'home'), { chain: ['home', 'hk'] }] },
  { client_group: 'proxy', type: 'selector', default: 'hk', client_chains: [...through('hk', 'asia'), { name: 'via-home', chain: ['home', 'hk'] }, ...through('auto', 'direct')] },
  {
    rule_group: 'main',
    rules: [
      { masks: ['openai.com', 'chatgpt.com'], action: 'allow', client_chain: 'auto' },
      { masks: ['netflix.com', 'nflxvideo.net'], action: 'allow', client_chain: 'asia' },
      { masks: '10.0.0.0/8', action: 'block' },
      all('proxy'),
    ],
  },
  { name: 'reality', address: '0.0.0.0:443', protocol: { type: 'tls', reality_targets: { 'www.google.com': { private_key: KEY, short_ids: ['0123456789abcdef'], dest: 'www.google.com:443', vision: true, protocol: { type: 'vless', user_id: uuid(1) } } } }, rules: 'main' },
  { name: 'hy2', address: '0.0.0.0:8443', transport: 'quic', quic_settings: { alpn_protocols: ['h3'], ...tls }, protocol: { type: 'hysteria2', password: uuid(2) }, rules: 'main' },
  { name: 'trojan', address: '0.0.0.0:2053', protocol: { type: 'tls', tls_targets: { 'cdn.example.com': { ...tls, protocol: { type: 'websocket', targets: [{ matching_path: '/ws', protocol: { type: 'trojan', password: uuid(3) } }] } } } }, rules: [all('proxy')] },
  {
    name: 'local-socks',
    address: '127.0.0.1:1080',
    protocol: { type: 'socks' },
    rules: [{ masks: { all: [{ masks: ['github.com'] }, { network: ['tcp'] }] }, action: 'allow', client_chain: { name: 'github-hop', address: '203.0.113.40:443', protocol: { type: 'http' } } }, all('direct')],
  },
]
