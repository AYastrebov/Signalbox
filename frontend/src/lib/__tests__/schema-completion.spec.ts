import { describe, expect, it } from 'vitest'
import shoes from '../../../../schema/shoes-config.panel-0.3.8-3.json'
import { schemaCompletionAt } from '../schema-completion'

/** Completes at the `|` in `text` against `schema`; returns the labels. */
function at(text: string, schema: object = shoes) {
  const lines = text.split('\n')
  const index = lines.findIndex((l) => l.includes('|'))
  const col = lines[index].indexOf('|')
  lines[index] = lines[index].replace('|', '')
  const result = schemaCompletionAt(lines, index, col, schema)
  return result && { ...result, labels: result.options.map((o) => o.label) }
}

describe('schemaCompletionAt with the shoes schema (#66)', () => {
  it('offers the first key of an entry', () => {
    const r = at('- a|')!
    expect(r.typed).toBe('a')
    expect(r.value).toBe(false)
    expect(r.labels).toEqual(expect.arrayContaining(['address', 'addresses', 'clash_api_address']))
  })

  it('offers later keys of an entry, without the ones already there', () => {
    const r = at('- address: 0.0.0.0:1\n  |')!
    expect(r.labels).toContain('protocol')
    expect(r.labels).not.toContain('address')
  })

  it('narrows a closed entry kind by the keys present', () => {
    // address only fits a server (and TUN) entry, never a DNS or rule group.
    const r = at('- address: 0.0.0.0:1\n  |')!
    expect(r.labels).not.toContain('dns_group')
    expect(r.labels).not.toContain('rule_group')
  })

  it('offers type as the first key of a protocol, before any protocol-specific key', () => {
    const r = at('- address: 0.0.0.0:1\n  protocol:\n    t|')!
    expect(r.labels).toEqual(['type'])
    expect(r.options[0].boost).toBe(1)
  })

  it('offers the protocol types as values', () => {
    const r = at('- address: 0.0.0.0:1\n  protocol:\n    type: s|')!
    expect(r.value).toBe(true)
    expect(r.typed).toBe('s')
    expect(r.labels).toEqual(expect.arrayContaining(['socks', 'shadowsocks', 'vless', 'hysteria2']))
  })

  it('offers enum values through a $ref (transport)', () => {
    expect(at('- address: 0.0.0.0:1\n  transport: |')!.labels).toEqual(['tcp', 'quic', 'udp'])
  })

  it('offers the keys of the chosen protocol once type is set', () => {
    const socks = at('- address: 0.0.0.0:1\n  protocol:\n    type: socks\n    |')!.labels
    expect(socks).toEqual(expect.arrayContaining(['udp_enabled']))
    expect(socks).not.toContain('type')
    const vless = at('- address: 0.0.0.0:1\n  protocol:\n    type: vless\n    |')!.labels
    expect(vless).not.toEqual(socks)
  })

  it('reads type from below the cursor too', () => {
    const r = at('- address: 0.0.0.0:1\n  protocol:\n    |\n    type: socks')!
    expect(r.labels).toContain('udp_enabled')
    expect(r.labels).not.toContain('type')
  })

  it("completes an entry's key after a nested block, at the entry's level", () => {
    const r = at('- address: 0.0.0.0:1\n  protocol:\n    type: socks\n  t|')!
    expect(r.labels).toContain('transport')
    expect(r.labels).not.toContain('udp_enabled')
  })

  it('finds the right entry among several', () => {
    const r = at('- client_group: exits\n  client_proxies: [direct]\n- address: 0.0.0.0:1\n  |')!
    expect(r.labels).toContain('protocol')
    expect(r.labels).not.toContain('client_proxies')
  })

  it('offers booleans', () => {
    expect(at('- address: 0.0.0.0:1\n  protocol:\n    type: socks\n    udp_enabled: |')!.labels).toEqual(['true', 'false'])
  })

  it('inserts block keys without a trailing space, and marks keys whose values it can suggest', () => {
    const r = at('- address: 0.0.0.0:1\n  pro|')!
    expect(r.options.find((o) => o.label === 'protocol')).toMatchObject({ apply: 'protocol:', opensValues: false })
    const type = at('- address: 0.0.0.0:1\n  protocol:\n    t|')!.options[0]
    expect(type).toMatchObject({ apply: 'type: ', opensValues: true })
  })

  it('carries the description', () => {
    const r = at('- address: 0.0.0.0:1\n  protocol:\n    t|')!
    expect(r.options[0].info).toMatch(/Protocol type/)
  })
})

describe('schemaCompletionAt paths', () => {
  const schema = {
    type: 'object',
    properties: {
      top: { type: 'string' },
      list: { type: 'array', items: { enum: ['one', 'two:three'] } },
      objs: { type: 'array', items: { type: 'object', properties: { a: { type: 'string' }, b: { const: 'x' } } } },
      nested: { type: 'object', properties: { deep: { type: 'object', properties: { leaf: { enum: [1, 2] } } } } },
    },
  }

  it('completes root keys of a mapping document', () => {
    expect(at('t|', schema)!.labels).toEqual(['top', 'list', 'objs', 'nested'])
  })

  it('offers enum list items, quoting values YAML would misread', () => {
    const r = at('list:\n  - |', schema)!
    expect(r.labels).toEqual(['one', 'two:three'])
    expect(r.options.map((o) => o.apply)).toEqual(['one', 'two:three'])
    const quoted = at('nested:\n  deep:\n    leaf: |', schema)!
    expect(quoted.options.map((o) => o.apply)).toEqual(['1', '2'])
  })

  it('handles a list flush with its key and items that are mappings', () => {
    expect(at('objs:\n- a: 1\n  |', schema)!.labels).toEqual(['b'])
    expect(at('objs:\n  - a: 1\n  - |', schema)!.labels).toEqual(['a', 'b'])
  })

  it('skips comments and blank lines', () => {
    expect(at('nested:\n  # note\n\n  deep:\n    |', schema)!.labels).toEqual(['leaf'])
  })

  it('returns null where the text does not nest', () => {
    expect(at('top: x\n    |', schema)).toBeNull()
    expect(at('top: "abc|', schema)).toBeNull()
  })

  it('survives a cyclic $ref', () => {
    const cyclic = { $defs: { n: { type: 'object', properties: { child: { $ref: '#/$defs/n' }, v: { type: 'boolean' } } } }, $ref: '#/$defs/n' }
    expect(at('child:\n  child:\n    |', cyclic)!.labels).toEqual(['child', 'v'])
  })
})
