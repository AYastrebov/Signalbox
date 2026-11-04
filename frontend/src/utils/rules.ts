import type { Proxy, Rule } from '../types/api'
import { isGroup } from '../types/api'
import { t } from '../i18n'

export type TargetKind = 'group' | 'exit' | 'direct' | 'reject'

export function targetKind(target: string, proxies: Record<string, Proxy> | null): TargetKind {
  if (target === 'REJECT') return 'reject'
  if (target === 'DIRECT') return 'direct'
  const p = proxies?.[target]
  return p && isGroup(p) ? 'group' : 'exit'
}

/** The rule's criteria: `payload` minus its `"<inbound> (<scope>): "` prefix. */
export function ruleCriteria(rule: Rule): string {
  const prefix = `${rule.shoes?.inbound} (${rule.shoes?.scope}): `
  if (rule.shoes && rule.payload.startsWith(prefix)) return rule.payload.slice(prefix.length)
  const m = /^.+? \([^)]*\): (.*)$/s.exec(rule.payload)
  return m ? m[1] : rule.payload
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

export function matchesRule(rule: Rule, needle: string): boolean {
  if (!needle) return true
  const n = needle.toLowerCase()
  return ruleCriteria(rule).toLowerCase().includes(n) || rule.proxy.toLowerCase().includes(n)
}
