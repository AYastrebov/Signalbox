// Writes the tiny rule-set files the stage 4 fixtures name, byte for byte from the formats
// shoes v0.3.7 decodes. Run `node make-files.mjs` here after a change; the outputs are committed.
// No dependencies beyond Node itself.
//
// - ads.srs: sing-box's binary rule set (src/rule_set/srs.rs, binary.rs): "SRS", version 1,
//   then a zlib stream holding a varint rule count and one default rule (tag 0) with a domain
//   keyword set (item tag 3: a varint count of varint-length strings), closed by tag 255 and the
//   invert flag (0).
// - geosite.dat: Xray's GeoSiteList protobuf (src/rule_set/geodata.rs): field 1 holds one
//   category with its code (1) and domains (2), each a kind (1: 2 is a domain suffix), a value
//   (2) and a boolean attribute (3: key 1, bool 2).
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))

function varint(n) {
  const out = []
  do {
    let b = n & 0x7f
    n >>>= 7
    if (n) b |= 0x80
    out.push(b)
  } while (n)
  return out
}
const text = (s) => [...Buffer.from(s, 'ascii')]
const str = (s) => [...varint(s.length), ...text(s)]

// SRS: one rule matching any domain containing "ads".
const rules = [...varint(1), 0, 3, ...varint(1), ...str('ads'), 255, 0]
writeFileSync(join(here, 'ads.srs'), Buffer.concat([Buffer.from('SRS\x01', 'latin1'), deflateSync(Buffer.from(rules))]))

// Protobuf: a length-delimited field, and a varint one.
const bytesField = (tag, body) => [(tag << 3) | 2, ...varint(body.length), ...body]
const numberField = (tag, n) => [(tag << 3) | 0, ...varint(n)]

const domain = (value, attrs = []) => [...numberField(1, 2), ...bytesField(2, text(value)), ...attrs.flatMap((a) => bytesField(3, [...bytesField(1, text(a)), ...numberField(2, 1)]))]
const category = (code, domains) => bytesField(1, [...bytesField(1, text(code)), ...domains.flatMap((d) => bytesField(2, d))])
const list = [...category('ads', [domain('ads.example.com', ['tracker']), domain('track.example.net')])]
writeFileSync(join(here, 'geosite.dat'), Buffer.from(list))
