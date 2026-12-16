import type { Rule } from '../types/api'
import { t } from '../i18n'
import { exitLabel } from './direct-routes'
import { criteriaLabel } from './rule-criteria'
import { UNNAMED } from './rule-origin'

export type TargetKind = 'exit' | 'path' | 'direct' | 'reject'

/** `chain[a -> b]`, `routes[a | b]`, `pool[a | b]`: a way out made of several. */
const PATH = /^(chain|routes|pool)\[(.*)\]$/s

/** What a target is: one exit, several in a path, or one of shoes' two built-in ones. */
export function targetKind(target: string): TargetKind {
  if (target === 'REJECT') return 'reject'
  if (target === 'DIRECT') return 'direct'
  return PATH.test(target) || target.includes(UNNAMED) ? 'path' : 'exit'
}

/** Splits at `by`, but not inside brackets. */
function split(text: string, by: string): string[] {
  const out: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '[') depth++
    else if (text[i] === ']') depth--
    else if (!depth && text.startsWith(by, i)) {
      out.push(text.slice(from, i))
      from = i + by.length
    }
  }
  return [...out, text.slice(from)]
}

/** A target in words: `hk → eu` for a chain, `hk or eu` for alternatives. */
export function targetLabel(target: string, inside = false): string {
  if (target === UNNAMED) return t('rules.target.unnamed')
  const m = PATH.exec(target)
  if (!m) return exitLabel(target)
  if (m[1] === 'chain') return split(m[2], ' -> ').map((x) => targetLabel(x, true)).join(' → ')
  const all = split(m[2], ' | ').map((x) => targetLabel(x)).join(` ${t('rules.criteria.or')} `)
  return inside ? `(${all})` : all
}

/** A rule's payload in two: the listener it's on, and its criteria as shoes prints them. */
function splitPayload(payload: string): { inbound: string; criteria: string } {
  const m = /^(.+?) \([^)]*\): (.*)$/s.exec(payload)
  return m ? { inbound: m[1], criteria: m[2] } : { inbound: '', criteria: payload }
}

/** The criteria in a payload (`<inbound> (<scope>): <criteria>`), in words. */
export const payloadCriteria = (payload: string) => criteriaLabel(splitPayload(payload).criteria)

/** A payload as one line: `<inbound>: <criteria>`, in words. */
export function payloadLabel(payload: string): string {
  const { inbound } = splitPayload(payload)
  return inbound ? `${inbound}: ${payloadCriteria(payload)}` : payloadCriteria(payload)
}

/** The rule's criteria in words, its payload's prefix read from the rule itself. */
export function ruleCriteria(rule: Rule): string {
  const prefix = `${rule.shoes?.inbound} (${rule.shoes?.scope}): `
  return rule.shoes && rule.payload.startsWith(prefix) ? criteriaLabel(rule.payload.slice(prefix.length)) : payloadCriteria(rule.payload)
}

/** A running rule, and every payload its connections may carry: its own, and its copies' in the layers below. */
export interface LiveRule {
  rule: Rule
  payloads: string[]
}

/** The rules of a listener, or of one of its targets that has its own, in match order. */
export interface LivePart {
  scope: string
  rules: LiveRule[]
}

export interface LiveListener {
  inbound: string
  parts: LivePart[]
}

/**
 * Each listener's rules once, in config order. shoes lists a listener's rules again for every layer
 * under it (`shoes.inherited`), and a connection carries the payload of the innermost one: the
 * copies fold into the rule they copy, by position. A target with rules of its own is a part.
 */
export function liveListeners(rules: readonly Rule[]): LiveListener[] {
  const inbounds = new Map<string, Map<string, Rule[]>>()
  for (const r of [...rules].sort((a, b) => a.index - b.index)) {
    const inbound = r.shoes?.inbound ?? t('rules.unknownListener')
    const scope = r.shoes?.scope ?? 'root'
    const scopes = inbounds.get(inbound) ?? new Map<string, Rule[]>()
    inbounds.set(inbound, scopes.set(scope, [...(scopes.get(scope) ?? []), r]))
  }
  return [...inbounds].map(([inbound, scopes]) => {
    const parts: LivePart[] = []
    for (const [scope, list] of scopes) {
      // The layer whose rules these are: the nearest above with rules of its own.
      const above = parts.filter((p) => scope.startsWith(`${p.scope}/`)).sort((a, b) => b.scope.length - a.scope.length)[0]
      if (above?.rules.length === list.length && list.every((r) => r.shoes?.inherited)) above.rules.forEach((x, i) => x.payloads.push(list[i].payload))
      else parts.push({ scope, rules: list.map((rule) => ({ rule, payloads: [rule.payload] })) })
    }
    // Of two rules with the same condition the first takes the traffic.
    for (const p of parts) {
      const seen = new Set<string>()
      for (const x of p.rules) {
        x.payloads = x.payloads.filter((payload) => !seen.has(payload))
        for (const payload of x.payloads) seen.add(payload)
      }
    }
    return { inbound, parts }
  })
}

/** A target's place in words: `own.example.com`, `cdn.example.com/b`. Empty for the listener itself. */
export function scopeLabel(scope: string, path?: string): string {
  const parts = scope.split('/')
  const names: string[] = []
  for (let i = 1; i < parts.length; i++) {
    const [kind, name] = [parts[i], parts[i + 1]]
    if (['tls', 'shadowtls', 'reality'].includes(kind)) {
      names.push(kind === 'tls' && name === 'default' ? t('rules.scope.default') : name)
      i++
    } else if (kind === 'websocket') {
      // The path is only known from the config, and only of the innermost.
      names.push(path && i + 2 >= parts.length ? path : t('rules.scope.websocket', { n: Number(name) + 1 }))
      i++
    }
  }
  return names.reduce((all, n) => (n.startsWith('/') || !all ? all + n : `${all}, ${n}`), '')
}
