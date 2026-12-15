import type { Proxy, Rule } from '../types/api'
import { isGroup } from '../types/api'
import { t } from '../i18n'
import { exitLabel } from './direct-routes'
import { criteriaLabel } from './rule-criteria'

export type TargetKind = 'group' | 'exit' | 'direct' | 'reject'

export function targetKind(target: string, proxies: Record<string, Proxy> | null): TargetKind {
  if (target === 'REJECT') return 'reject'
  if (target === 'DIRECT') return 'direct'
  const p = proxies?.[target]
  return p && isGroup(p) ? 'group' : 'exit'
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

export interface RuleSection {
  inbound: string
  rules: Rule[]
}

/** One section per listener, in config order (first appearance), rules by index. */
export function sectionsByListener(rules: readonly Rule[]): RuleSection[] {
  const out = new Map<string, Rule[]>()
  for (const r of [...rules].sort((a, b) => a.index - b.index)) {
    const key = r.shoes?.inbound ?? t('rules.unknownListener')
    const list = out.get(key) ?? []
    list.push(r)
    out.set(key, list)
  }
  return [...out].map(([inbound, list]) => ({ inbound, rules: list }))
}

/** Whether a search finds the rule: by what the page shows, or by what shoes calls it. */
export function matchesRule(rule: Rule, needle: string): boolean {
  const n = needle.toLowerCase()
  return [ruleCriteria(rule), exitLabel(rule.proxy), rule.proxy].some((s) => s.toLowerCase().includes(n))
}
