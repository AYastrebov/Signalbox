// Stage 4's rule group forms (specs/27-protocol-forms.md, "Stage 4", the rules form and the
// rule-set files form): EntryForm with kind 'rule_group' and its rule cards, and with kind
// 'rule_source_group' (shoes 0.3.7's rule-set group, spec 28) and its source cards.
import { toRaw } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import EntryForm from '../EntryForm.vue'
import { field, schema } from './helpers'

vi.mock('../../../composables/useHubEntries', async () => {
  const h = await import('./helpers')
  return { useHubEntries: () => ({ generate: h.generate }) }
})

enableAutoUnmount(afterEach)

type Entry = Record<string, unknown>

const socks = (name: string): Entry => ({
  client_group: name,
  client_proxies: [{ name: `${name}-1`, address: '203.0.113.7:1080', protocol: { type: 'socks' } }],
})
const EXITS = new Map<string, Entry>([
  ['nl', socks('nl')],
  ['de', socks('de')],
])

type Extra = Partial<{ ruleGroups: Map<string, Entry>; dirs: { config: string; data: string }; fresh: boolean; kind: 'rule_group' | 'rule_source_group'; ruleCacheDir: string | null }>
function mountGroup(entry: Entry, extra: Extra = {}) {
  const wrapper = mount(EntryForm, {
    props: {
      modelValue: entry,
      schema,
      side: 'server' as const,
      kind: 'rule_source_group' in entry ? ('rule_source_group' as const) : ('rule_group' as const),
      existingNames: [],
      usedPorts: [],
      clientGroups: EXITS,
      ...extra,
      'onUpdate:modelValue': (next: Entry) => wrapper.setProps({ modelValue: next }),
    },
    attachTo: document.body,
  })
  return wrapper
}

type Wrapper = ReturnType<typeof mountGroup>
const last = (w: Wrapper) => (w.emitted('update:modelValue') as Entry[][] | undefined)?.at(-1)?.[0]
const problems = (w: Wrapper) => w.emitted('problems')!.at(-1)![0] as { path: string; messageKey: string }[]
const optionValues = (sel: { findAll(s: string): { attributes(n: string): string | undefined }[] }) => sel.findAll('option').map((o) => o.attributes('value'))

describe('the rules form', () => {
  it("a rule written with 0.3.7's conditions key opens as conditions and saves under that key", async () => {
    const rules = [{ conditions: { domain: ['a.example'] }, action: 'block' }]
    const w = mountGroup({ rule_group: 'c', rules })
    expect(w.find('[data-match-yaml]').exists()).toBe(false)
    expect(w.findAll('[data-rule="0"] [data-condition]')).toHaveLength(1)
    // Not left in Other fields as an unknown key.
    expect(w.findAll('[data-rule="0"] textarea').map((t) => (t.element as HTMLTextAreaElement).value).join('')).not.toContain('conditions')
    await w.get('[data-rule="0"] [data-condition-value]').setValue('b.example')
    expect(last(w)!.rules).toEqual([{ conditions: { domain: ['b.example'] }, action: 'block' }])
    expect(problems(w)).toEqual([])
  })

  it('a policy group with legacy masks opens as conditions and saves unchanged', async () => {
    const rules = [
      { mask: 'example.com', action: 'allow', client_chain: 'nl' },
      { masks: ['10.0.0.0/8', 'example.org'], action: 'block' },
      { masks: { domain_suffix: ['a.com', 'b.com'] } },
      { masks: [{ ip_cidr: ['192.0.2.0/24'] }, 'example.net'], action: 'allow' },
    ]
    const entry = { rule_group: 'strict', rules }
    const w = mountGroup(entry)
    expect(w.findAll('[data-rule]')).toHaveLength(4)
    expect(w.find('[data-match-yaml]').exists()).toBe(false)
    // A single legacy string, a list of them, one predicate, and a list mixing both.
    expect(w.findAll('[data-rule="0"] [data-condition]')).toHaveLength(1)
    expect(w.findAll('[data-rule="1"] [data-condition]')).toHaveLength(1)
    expect(w.findAll('[data-rule="1"] [data-condition-value]')).toHaveLength(2)
    expect(w.findAll('[data-rule="3"] [data-condition]')).toHaveLength(2)
    expect((w.get('[data-rule="2"] [data-condition-type]').element as HTMLSelectElement).value).toBe('domain_suffix')
    expect(problems(w)).toEqual([])
    // An edit and its undo: every mask is the value the entry came with, the `mask` alias kept.
    const input = w.get('[data-rule="0"] [data-condition-value]')
    await input.setValue('example.de')
    expect(last(w)!.rules).toEqual([{ ...rules[0], mask: 'example.de' }, ...rules.slice(1)])
    await input.setValue('example.com')
    const out = last(w)!
    expect(out).toEqual(entry)
    expect(Object.keys((out.rules as Entry[])[0])).toEqual(['mask', 'action', 'client_chain'])
    const value = w.get('[data-rule="3"] [data-condition-value]')
    await value.setValue('192.0.2.0/25')
    await value.setValue('192.0.2.0/24')
    // The value itself, not an equal copy (the mount's props are reactive, hence toRaw).
    expect(toRaw((last(w)!.rules as Entry[])[3].masks)).toBe(rules[3].masks)
  })

  it('all, any and not open as conditions inside conditions and survive a save of another field (spec 28 B10)', async () => {
    const masks = { all: [{ domain_suffix: ['example.com'] }, { not: { destination_port: [80] } }] }
    const nested = [{ any: [{ domain: ['a.com'] }] }, 'b.com']
    const entry = { rule_group: 'odd', rules: [{ masks, action: 'block' }, { masks: nested }, { masks: { domain: ['c.com'] } }] }
    const w = mountGroup(entry)
    expect(w.find('[data-match-yaml]').exists()).toBe(false)
    // Rule 1: one condition, All of these, holding a domain and a None of these with a port.
    const all = w.get('[data-rule="0"] [data-conditions="rules.0.masks.all"]')
    expect(w.get('[data-rule="0"] [data-conditions="rules.0.masks"] > [data-condition="0"] [data-condition-type]').element).toHaveProperty('value', 'all')
    expect(all.findAll(':scope > [data-condition]')).toHaveLength(2)
    expect(all.get('[data-conditions="rules.0.masks.all.1.not"] [data-condition-value]').element).toHaveProperty('value', '80')
    expect(all.get('[data-conditions="rules.0.masks.all.1.not"] [data-condition-type]').attributes('aria-label')).toBe('Condition 1.2.1 type')
    expect(w.find('[data-rule="1"] [data-conditions="rules.1.masks.0.any"]').exists()).toBe(true)
    expect(problems(w)).toEqual([])
    await w.get(`${field('rule_group')} input`).setValue('odder')
    const rules = last(w)!.rules as Entry[]
    expect(toRaw(rules[0].masks)).toBe(masks)
    expect(toRaw(rules[1].masks)).toBe(nested)
    expect(last(w)).toEqual({ ...entry, rule_group: 'odder' })
  })

  it('edits, adds and removes conditions inside all and not', async () => {
    const masks = { all: [{ domain_suffix: ['example.com'] }, { not: { destination_port: [80] } }] }
    const w = mountGroup({ rule_group: 'deep', rules: [{ masks, action: 'block' }] })
    const mask = () => (last(w)!.rules as Entry[])[0].masks
    await w.get('[data-conditions="rules.0.masks.all.1.not"] [data-condition-value]').setValue('8080')
    expect(mask()).toEqual({ all: [{ domain_suffix: ['example.com'] }, { not: { destination_port: [8080] } }] })
    // Add inside the all: a blank condition, flagged where it sits.
    await w.get('[data-conditions="rules.0.masks.all"] > .conditions-add [data-condition-add]').trigger('click')
    expect(mask()).toEqual({ all: [{ domain_suffix: ['example.com'] }, { not: { destination_port: [8080] } }, { domain_suffix: [''] }] })
    expect(problems(w).map((p) => p.path)).toEqual(['rules.0.masks.all.2.domain_suffix.0'])
    // Address masks inside all: one is a string, a second makes a {masks} leaf.
    const third = () => w.get('[data-conditions="rules.0.masks.all"] > [data-condition="2"]')
    await third().get('[data-condition-type]').setValue('legacy')
    await third().get('[data-condition-value]').setValue('a.example')
    expect((mask() as { all: unknown[] }).all[2]).toBe('a.example')
    await third().get('[data-condition-value-add]').trigger('click')
    await third().findAll('[data-condition-value]')[1].setValue('b.example')
    expect((mask() as { all: unknown[] }).all[2]).toEqual({ masks: ['a.example', 'b.example'] })
    expect(problems(w)).toEqual([])
    // Remove the not; then empty the all, which the rules flag on the list.
    await w.get('[data-conditions="rules.0.masks.all"] > [data-condition="1"] [data-condition-remove]').trigger('click')
    expect(mask()).toEqual({ all: [{ domain_suffix: ['example.com'] }, { masks: ['a.example', 'b.example'] }] })
    for (let n = 0; n < 2; n++) await w.get('[data-conditions="rules.0.masks.all"] > [data-condition="0"] [data-condition-remove]').trigger('click')
    expect(mask()).toEqual({ all: [] })
    expect(problems(w).map((p) => [p.path, p.messageKey])).toEqual([['rules.0.masks.all', 'forms.problem.rule.matchEmpty']])
    expect(w.get('[data-conditions="rules.0.masks.all"]').text()).toContain('Add at least one condition')
  })

  it('a condition turned into all, any or not goes inside it, and comes back out', async () => {
    const w = mountGroup({ rule_group: 'wrap', rules: [{ masks: { domain: ['a.example'] }, action: 'block' }] })
    const mask = () => (last(w)!.rules as Entry[])[0].masks
    const type = () => w.get('[data-conditions="rules.0.masks"] > [data-condition="0"] [data-condition-type]')
    await type().setValue('not')
    expect(mask()).toEqual({ not: { domain: ['a.example'] } })
    expect(w.get('[data-conditions="rules.0.masks.not"] [data-condition-value]').element).toHaveProperty('value', 'a.example')
    await type().setValue('all')
    expect(mask()).toEqual({ all: [{ domain: ['a.example'] }] })
    await type().setValue('domain')
    expect(mask()).toEqual({ domain: ['a.example'] })
  })

  it('says why a Match is YAML: the conditions can’t show it, or the operator chose it', async () => {
    const entry = { rule_group: 'why', rules: [{ masks: { domain: 'a.com' }, action: 'block' }, { masks: { domain: ['c.com'] } }] }
    const w = mountGroup(entry)
    expect(w.get('[data-rule="0"] [data-match-yaml]').text()).toContain("The conditions can't show this Match")
    await w.get('[data-rule="1"] [data-match-to-yaml]').trigger('click')
    const chosen = w.get('[data-rule="1"] [data-match-yaml]').text()
    expect(chosen).toContain('Saved exactly as written. Use conditions')
    expect(chosen).not.toContain("can't show")
  })

  it('a new Match switched to YAML opens clean, and its blank conditions come back', async () => {
    const blank = { masks: { domain_suffix: [''] }, action: 'allow' }
    const w = mountGroup({ rule_group: 'fresh', rules: [blank] }, { fresh: true })
    await w.get('[data-rule="0"] [data-match-to-yaml]').trigger('click')
    const block = w.get('[data-rule="0"] [data-match-yaml]')
    expect((block.get('textarea').element as HTMLTextAreaElement).value).toBe('')
    expect(block.text()).not.toContain('required')
    expect(block.find('[aria-invalid="true"]').exists()).toBe(false)
    // Nothing typed yet: the rule has no Match, which a save flags as the rules do.
    expect((last(w)!.rules as Entry[])[0]).toEqual({ action: 'allow' })
    // Only the rule's own message: not what's left of the item shapes the schema tried (a
    // rule-set file's path, "action" unknown there, the mask alias), found in the 2026-11-07 retest.
    expect(problems(w)).toEqual([{ path: 'rules.0.masks', messageKey: 'forms.problem.rule.matchEmpty', covers: 'rules.0' }])
    // Use conditions brings the blank condition back, first in the rule.
    await w.get('[data-rule="0"] [data-match-conditions]').trigger('click')
    expect(w.findAll('[data-rule="0"] [data-condition]')).toHaveLength(1)
    const back = (last(w)!.rules as Entry[])[0]
    expect(back).toEqual(blank)
    expect(Object.keys(back)).toEqual(['masks', 'action'])
    // A Match with a value typed goes to YAML as it is.
    await w.get('[data-rule="0"] [data-condition-value]').setValue('a.example')
    await w.get('[data-rule="0"] [data-match-to-yaml]').trigger('click')
    expect((w.get('[data-rule="0"] [data-match-yaml] textarea').element as HTMLTextAreaElement).value).toContain('a.example')
  })

  it('block drops the chain and override_address and restores them', async () => {
    const rule = { masks: 'example.com', action: 'allow', client_chain: 'nl', override_address: '192.0.2.1:443', no_resolve: true }
    const w = mountGroup({ rule_group: 'r', rules: [rule] })
    const action = w.get('[data-rule="0"] [data-rule-action]')
    expect((action.element as HTMLSelectElement).value).toBe('exit')
    await action.setValue('block')
    expect(last(w)!.rules).toEqual([{ masks: 'example.com', action: 'block', no_resolve: true }])
    expect(w.find('[data-rule="0"] [data-rule-exit]').exists()).toBe(false)
    expect(w.find(field('rules.0.override_address')).exists()).toBe(false)
    expect(problems(w)).toEqual([])
    await w.get('[data-rule="0"] [data-rule-action]').setValue('exit')
    const back = (last(w)!.rules as Entry[])[0]
    expect(back).toEqual(rule)
    expect(Object.keys(back)).toEqual(Object.keys(rule))
    // Direct keeps the override (it's allow) and drops the chain; the exit comes back after it.
    await w.get('[data-rule="0"] [data-rule-action]').setValue('direct')
    expect((last(w)!.rules as Entry[])[0]).toEqual({ masks: 'example.com', action: 'allow', override_address: '192.0.2.1:443', no_resolve: true })
    await w.get('[data-rule="0"] [data-rule-action]').setValue('exit')
    expect((last(w)!.rules as Entry[])[0]).toEqual(rule)
  })

  it('warns, without blocking, about a block rule with no_resolve and an IP condition', () => {
    const w = mountGroup({ rule_group: 'r', rules: [{ masks: { ip_cidr: ['10.0.0.0/8'] }, action: 'block', no_resolve: true }] })
    expect(problems(w)).toEqual([])
    expect(w.get('[data-rule="0"] [data-warning]').text()).toContain('IP conditions')
  })

  it('a rule through a chain checks its hops', async () => {
    const w = mountGroup({ rule_group: 'r', rules: [{ masks: { domain_suffix: ['example.com'] }, client_chains: ['nl', 'direct'] }] })
    expect((w.get('[data-rule="0"] [data-rule-action]').element as HTMLSelectElement).value).toBe('chain')
    expect(problems(w).map((p) => [p.path, p.messageKey])).toEqual([['rules.0.client_chains.1', 'forms.problem.exit.directHop0']])
    expect(w.get('[data-rule="0"] [data-hop="1"]').text()).toMatch(/first hop/i)
    // A new chain picked from Direct uses the spelling RouteChoice writes: client_chain.
    const w2 = mountGroup({ rule_group: 'r2', rules: [{ masks: 'example.com' }] })
    await w2.get('[data-rule="0"] [data-rule-action]').setValue('chain')
    expect((last(w2)!.rules as Entry[])[0]).toEqual({ masks: 'example.com', client_chain: ['nl'] })
  })

  it('an inline client in a chain opens the action as YAML', () => {
    const client = { address: '203.0.113.9:1080', protocol: { type: 'socks' } }
    const w = mountGroup({ rule_group: 'r', rules: [{ masks: 'example.com', client_chain: [client] }] })
    expect((w.get('[data-rule="0"] [data-rule-action]').element as HTMLSelectElement).value).toBe('yaml')
    expect(w.find('[data-rule="0"] [data-route-yaml]').exists()).toBe(true)
  })

  it('the rule-set group condition writes {rule_source_group} and offers the rule-set groups only', async () => {
    const ruleGroups = new Map<string, Entry>([
      ['geo', { rule_source_group: 'geo', rules: ['geosite.srs'] }],
      ['ads', { rule_source_group: 'ads', rules: [{ path: 'ads.mrs', behavior: 'domain' }] }],
      ['strict', { rule_group: 'strict', rules: [{ masks: 'example.com' }] }],
    ])
    const w = mountGroup({ rule_group: 'r', rules: [{ masks: { rule_source_group: 'geo' }, action: 'block' }] }, { ruleGroups })
    expect(optionValues(w.get('[data-rule="0"] [data-condition-group]'))).toEqual(['geo', 'ads'])
    // A new condition switched to Rule-set group starts on the first rule-set group.
    await w.get('[data-rule="0"] [data-condition-add]').trigger('click')
    await w.get('[data-rule="0"] [data-condition="1"] [data-condition-type]').setValue('rule_source_group')
    expect((last(w)!.rules as Entry[])[0].masks).toEqual([{ rule_source_group: 'geo' }, { rule_source_group: 'geo' }])
    // Without any rule-set group the condition type is offered only when the rule already uses it.
    const w2 = mountGroup({ rule_group: 'r', rules: [{ masks: 'example.com' }] }, { ruleGroups: new Map([['strict', ruleGroups.get('strict')!]]) })
    const types = w2.get('[data-rule="0"] [data-condition-type]').findAll('option')
    expect(types.find((o) => o.attributes('value') === 'rule_source_group')!.attributes('disabled')).toBeDefined()
    expect(types.find((o) => o.attributes('value') === 'rule_group')).toBeUndefined()
  })

  it('network and protocol are checkboxes in shoes’ order, written as one value or a list (spec 28 B1)', async () => {
    const w = mountGroup({ rule_group: 'r', rules: [{ masks: { protocol: 'dtls' }, action: 'allow' }] })
    expect(w.find('[data-match-yaml]').exists()).toBe(false)
    const boxes = w.findAll('[data-rule="0"] [data-condition-choice]')
    expect(boxes.map((b) => b.attributes('data-condition-choice'))).toEqual(['stun', 'dtls'])
    expect(boxes.map((b) => (b.element as HTMLInputElement).checked)).toEqual([false, true])
    expect(w.get('[data-rule="0"] [data-condition="0"]').text()).toContain('the listener reads the first UDP datagram')
    // Ticked after DTLS, STUN still comes first, as shoes lists them.
    await boxes[0].setValue(true)
    expect((last(w)!.rules as Entry[])[0].masks).toEqual({ protocol: ['stun', 'dtls'] })
    await boxes[1].setValue(false)
    expect((last(w)!.rules as Entry[])[0].masks).toEqual({ protocol: 'stun' })
    // A new Network condition starts with nothing ticked, and the rules ask for one.
    await w.get('[data-rule="0"] [data-condition-add]').trigger('click')
    await w.get('[data-rule="0"] [data-condition="1"] [data-condition-type]').setValue('network')
    expect((last(w)!.rules as Entry[])[0].masks).toEqual([{ protocol: 'stun' }, { network: [] }])
    expect(problems(w).map((p) => [p.path, p.messageKey])).toEqual([['rules.0.masks.1.network', 'forms.problem.rule.choicesEmpty']])
    await w.get('[data-rule="0"] [data-condition="1"] [data-condition-choice="udp"]').setValue(true)
    expect((last(w)!.rules as Entry[])[0].masks).toEqual([{ protocol: 'stun' }, { network: 'udp' }])
    expect(problems(w)).toEqual([])
  })

  it('a rule group holds rules only: no type switch, and items the cards can’t show open as YAML', async () => {
    const w = mountGroup({ rule_group: 'r', rules: [{ masks: 'example.com', action: 'block' }] })
    expect(w.find('[data-rule-group-type]').exists()).toBe(false)
    expect(w.find('[data-rule="0"]').exists()).toBe(true)
    expect(w.find('[data-source-add]').exists()).toBe(false)
    // A bare path (refused by shoes 0.3.7) or a flat source policy: the items as YAML, unchanged.
    const bare = { rule_group: 'old', rules: ['geosite.srs', { masks: 'example.com' }] }
    const w2 = mountGroup(bare)
    expect(w2.find('[data-rule]').exists()).toBe(false)
    expect(w2.find(field('rules')).exists()).toBe(true)
    expect(w.find(field('rules')).exists()).toBe(false)
    expect(problems(w2).map((p) => [p.path, p.messageKey])).toContainEqual(['rules.0', 'forms.problem.rule.bareString'])
    const flat = mountGroup({ rule_group: 'flat', rules: [{ path: 'ads.srs', action: 'block' }] })
    expect(flat.find('[data-rule]').exists()).toBe(false)
    expect(problems(flat)).toEqual([])
  })
})

describe('the rule-set files form', () => {
  it('a rule-set source asks for a format for .dat and code for DAT', async () => {
    const w = mountGroup({ rule_source_group: 'geo', rules: ['geosite.dat', '/srv/rules/ads.yaml'] }, { dirs: { config: '/etc/signalbox', data: '/var/lib/signalbox' } })
    expect(w.find('[data-rule-group-type]').exists()).toBe(false)
    expect(w.find('[data-rule]').exists()).toBe(false)
    expect(w.findAll('[data-source]')).toHaveLength(2)
    // A relative path resolves under the config dir; an absolute one is shown as it is.
    expect(w.get('[data-source="0"] [data-source-resolved]').text()).toContain('/etc/signalbox/geosite.dat')
    expect(w.find('[data-source="1"] [data-source-resolved]').exists()).toBe(false)
    expect(problems(w).map((p) => [p.path, p.messageKey])).toEqual([
      ['rules.0', 'forms.problem.rule.sourceDetect'],
      ['rules.1', 'forms.problem.rule.sourceBehaviorRequired'],
    ])
    expect(w.get('[data-source="0"]').text()).toContain('needs its format picked')
    await w.get('[data-source="0"] [data-source-format]').setValue('geosite_dat')
    expect((last(w)!.rules as unknown[])[0]).toEqual({ path: 'geosite.dat', format: 'geosite_dat' })
    expect(problems(w).map((p) => [p.path, p.messageKey])).toContainEqual(['rules.0.code', 'forms.problem.rule.sourceCode'])
    expect(w.find(field('rules.0.code')).exists()).toBe(true)
    expect(w.find(field('rules.0.attributes')).exists()).toBe(true)
    expect(w.find('[data-source="0"] [data-source-behavior]').exists()).toBe(false)
    await w.get(`${field('rules.0.code')} input`).setValue('google')
    expect((last(w)!.rules as unknown[])[0]).toEqual({ path: 'geosite.dat', format: 'geosite_dat', code: 'google' })
    // GeoIP takes no attributes; Mihomo YAML takes a behavior and no code, which waits in memory.
    await w.get('[data-source="0"] [data-source-format]').setValue('geoip_dat')
    expect(w.find(field('rules.0.attributes')).exists()).toBe(false)
    await w.get('[data-source="0"] [data-source-format]').setValue('mihomo_yaml')
    expect((last(w)!.rules as unknown[])[0]).toEqual({ path: 'geosite.dat', format: 'mihomo_yaml' })
    expect(w.find('[data-source="0"] [data-source-behavior]').exists()).toBe(true)
    await w.get('[data-source="0"] [data-source-format]').setValue('geosite_dat')
    expect((last(w)!.rules as unknown[])[0]).toEqual({ path: 'geosite.dat', format: 'geosite_dat', code: 'google' })
    // A path-only source stays a string.
    await w.get('[data-source="1"] [data-source-path]').setValue('/srv/rules/ads.txt')
    expect((last(w)!.rules as unknown[])[1]).toBe('/srv/rules/ads.txt')
  })

  it('a download is a card of its own, added once a rule cache folder is set (spec 28 B11)', async () => {
    // No cache folder: the form offers files only, and says where to set one.
    const bare = mountGroup({ rule_source_group: 'lists', rules: ['a.srs'] }, { ruleCacheDir: null })
    expect(bare.find('[data-source-add-remote]').exists()).toBe(false)
    expect(bare.get('[data-source-needs-cache]').text()).toContain('rule cache folder')
    bare.unmount()

    const w = mountGroup({ rule_source_group: 'lists', rules: ['a.srs'] }, { ruleCacheDir: 'rule-cache' })
    expect(w.find('[data-source-needs-cache]').exists()).toBe(false)
    await w.get('[data-source-add-remote]').trigger('click')
    const download = { client_chain: 'direct', bootstrap_url: 'system' }
    expect((last(w)!.rules as unknown[])[1]).toEqual({ url: '', download })
    expect(problems(w).map((p) => [p.path, p.messageKey])).toEqual([['rules.1.url', 'forms.problem.required']])
    // A URL, not a path; the format is read from the URL's path.
    expect(w.find('[data-source="1"] [data-source-path]').exists()).toBe(false)
    await w.get(`${field('rules.1.url')} input`).setValue('https://example.net/lists/ads.txt?v=2')
    expect(problems(w).map((p) => [p.path, p.messageKey])).toEqual([['rules.1.behavior', 'forms.problem.rule.sourceBehaviorRequired']])
    await w.get('[data-source="1"] [data-source-behavior]').setValue('domain')
    await w.get(`${field('rules.1.update_interval')} input`).setValue('12h')
    expect((last(w)!.rules as unknown[])[1]).toEqual({ url: 'https://example.net/lists/ads.txt?v=2', download, behavior: 'domain', update_interval: '12h' })
    expect(problems(w)).toEqual([])
    expect(w.get('[data-source="1"] legend').text()).toBe('Download 2 · https://example.net/lists/ads.txt?v=2')
    // The download's two keys sit under More options.
    expect(w.find(field('rules.1.download.bootstrap_url')).exists()).toBe(true)
  })

  it('an existing download without a cache folder is flagged, not hidden', () => {
    const rules = [{ url: 'https://example.net/a.srs', download: { client_chain: 'direct', bootstrap_url: 'system' } }]
    const w = mountGroup({ rule_source_group: 'lists', rules }, { ruleCacheDir: null })
    expect(w.findAll('[data-source]')).toHaveLength(1)
    expect(problems(w).map((p) => [p.path, p.messageKey])).toEqual([['rules.0.url', 'forms.problem.rule.sourceNeedsCache']])
  })

  it('a remote source that names its cache file opens the items as YAML', () => {
    const rules = [{ url: 'https://example.net/a.srs', path: 'rule-cache/a.srs', download: { client_chain: 'direct', bootstrap_url: 'system' } }]
    const w = mountGroup({ rule_source_group: 'lists', rules }, { ruleCacheDir: 'rule-cache' })
    expect(w.find('[data-source]').exists()).toBe(false)
    expect(w.find(field('rules')).exists()).toBe(true)
  })

  it('a rule-set group with an expression opens its items as YAML, unchanged', async () => {
    const entry = { rule_source_group: 'mix', rules: ['ads.srs', { rule_source_group: 'other' }] }
    const w = mountGroup(entry, { ruleGroups: new Map([['other', { rule_source_group: 'other', rules: ['o.srs'] }]]) })
    expect(w.find('[data-source]').exists()).toBe(false)
    expect(w.find(field('rules')).exists()).toBe(true)
    expect(problems(w)).toEqual([])
    await w.get(`${field('rule_source_group')} input`).setValue('mixed')
    expect(last(w)).toEqual({ ...entry, rule_source_group: 'mixed' })
  })

  it('names a rule-set group in the namespace it shares with the rule groups', async () => {
    const w = mountGroup({ rule_source_group: 'lists', rules: ['a.srs'] }, {})
    await w.setProps({ existingNames: ['lists'] })
    expect(problems(w).map((p) => [p.path, p.messageKey])).toContainEqual(['rule_source_group', 'forms.problem.nameTaken'])
  })
})
