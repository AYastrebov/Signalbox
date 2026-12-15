// A rule's criteria in words. shoes 0.3.7 prints the expression as JSON (rules/mod.rs, `Expression`:
// one key per condition, `masks` for address masks, a rule-set file as its source), so a listener's
// "allow everything" reads `{"masks":"0.0.0.0/0"}`. Older ones print the masks bare. Whatever isn't
// recognised whole, such as an expression shoes cut at 4096 bytes, stays as printed.
import { currentLocale, t } from '../i18n'

/** The mask for every address, names and IPv6 included (address.rs, `AddressMask::ANY`). */
const ANY_ADDRESS = '0.0.0.0/0'

/** A condition's words, and whether it needs brackets inside `and`, `or` or `not`. */
interface Words {
  text: string
  many: boolean
}

class Unknown extends Error {}

const one = (text: string): Words => ({ text, many: false })

function listOf(v: unknown): string[] {
  const list = Array.isArray(v) ? v : [v]
  if (list.length === 0 || !list.every((x) => typeof x === 'string' || typeof x === 'number')) throw new Unknown()
  return list.map(String)
}

function joined(v: unknown, each: (s: string) => string = (s) => s): Words {
  const list = listOf(v)
  return { text: list.map(each).join(', '), many: list.length > 1 }
}

function masks(v: unknown): Words {
  const list = listOf(v)
  if (list.includes(ANY_ADDRESS)) return one(t('rules.criteria.everything'))
  // Every address on one port.
  return joined(list, (m) => (m.startsWith(`${ANY_ADDRESS}:`) ? t('rules.criteria.port', { list: m.slice(ANY_ADDRESS.length + 1) }) : m))
}

/** Conditions whose values follow a word: `port 443, 8443`. */
const LED: Record<string, string> = {
  domain: 'rules.criteria.domain',
  subdomains: 'rules.criteria.subdomains',
  domain_pattern: 'rules.criteria.domainPattern',
  domain_keyword: 'rules.criteria.domainKeyword',
  domain_regex: 'rules.criteria.domainRegex',
  destination_port: 'rules.criteria.port',
  rule_source_group: 'rules.criteria.ruleSet',
}

function combined(v: unknown, joint: string): Words {
  if (!Array.isArray(v) || v.length === 0) throw new Unknown()
  if (v.length === 1) return words(v[0])
  return { text: v.map((x) => bracketed(words(x))).join(` ${joint} `), many: true }
}

const bracketed = (w: Words) => (w.many ? `(${w.text})` : w.text)

function words(v: unknown): Words {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return masks(v)
  if ('path' in v) {
    const { path } = v as { path: unknown }
    if (typeof path !== 'string') throw new Unknown()
    return one(path ? t('rules.criteria.file', { path }) : t('rules.criteria.download'))
  }
  const entries = Object.entries(v)
  if (entries.length !== 1) throw new Unknown()
  const [key, value] = entries[0]
  if (Object.hasOwn(LED, key)) {
    const w = joined(value)
    return { ...w, text: t(LED[key], { list: w.text }) }
  }
  switch (key) {
    case 'masks':
      return masks(value)
    case 'any_destination':
      if (value !== true) throw new Unknown()
      return one(t('rules.criteria.everything'))
    case 'domain_suffix':
    case 'ip_cidr':
      return joined(value)
    case 'destination_port_range': {
      const w = joined(value, (r) => r.replace(':', '–'))
      return { ...w, text: t('rules.criteria.port', { list: w.text }) }
    }
    case 'network':
    case 'protocol':
      return joined(value, (s) => s.toUpperCase())
    case 'all':
      return combined(value, t('rules.criteria.and'))
    case 'any':
      return combined(value, t('rules.criteria.or'))
    case 'not':
      return { text: t('rules.criteria.not', { what: bracketed(words(value)) }), many: false }
    default:
      throw new Unknown()
  }
}

function read(criteria: string): string {
  if (criteria === 'match all') return t('rules.criteria.everything')
  try {
    return words(JSON.parse(criteria)).text
  } catch {
    return criteria
  }
}

// Every open connection asks on every frame, and they share a handful of rules.
const cache = new Map<string, string>()
const CACHE_SIZE = 1000

/** A rule's criteria, as shoes prints them, in words. Reactive to the locale. */
export function criteriaLabel(criteria: string): string {
  const key = `${currentLocale()} ${criteria}`
  let label = cache.get(key)
  if (label === undefined) {
    label = read(criteria)
    if (cache.size >= CACHE_SIZE) cache.clear()
    cache.set(key, label)
  }
  return label
}
