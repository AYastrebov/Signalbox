import type { Connection } from '../../types/api'

let n = 0

/** A connection with sensible defaults; override any field. */
export function conn(over: Partial<Omit<Connection, 'metadata'>> & { metadata?: Partial<Connection['metadata']> } = {}): Connection {
  n++
  const { metadata, ...rest } = over
  return {
    id: `id-${n}`,
    upload: 0,
    download: 0,
    start: '2026-11-04T12:00:00+00:00',
    chains: ['eu-hy2', 'eu'],
    providerChains: [],
    rule: 'Shoes',
    rulePayload: 'reality (root): ["openai.com"]',
    shoesGeneration: 1,
    ...rest,
    metadata: {
      network: 'tcp',
      type: 'VLESS',
      sourceIP: '203.0.113.24',
      sourcePort: '50123',
      destinationIP: '',
      destinationPort: '443',
      host: 'chat.openai.com',
      sniffHost: '',
      sniffProtocol: '',
      dnsMode: 'normal',
      inboundName: 'reality',
      process: '',
      processPath: '',
      remoteDestination: 'chat.openai.com:443',
      shoesOriginalDestination: 'chat.openai.com:443',
      ...metadata,
    },
  }
}
