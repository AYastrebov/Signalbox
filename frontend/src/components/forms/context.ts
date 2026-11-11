// What every control in an entry form shares, provided by EntryForm: the schema, the side,
// the problems and who shows them, and whether the operator has tried to submit.
import { inject, onScopeDispose, provide, reactive, shallowRef, toRaw, watchEffect, type InjectionKey, type Ref } from 'vue'
import { problemId, type FieldProblem } from '../../forms/rules'
import type { Side } from '../../forms/registry'
import type { Schema } from '../../lib/schema-walk'
import type { PemHolds } from '../certificates/certificate-info'
import type { HubDirs } from '../../types/hub'

type Obj = Record<string, unknown>

/** Field paths are the segments joined with dots, as FieldProblem.path is. Display only. */
export const pathOf = (segments: string[]) => segments.filter((s) => s !== '').join('.')

interface Claim {
  paths: string[]
  /** Also takes the problems under this path (a field edited as YAML, or a list). */
  deep: boolean
}

export interface FormContext {
  root: Schema
  side: Side
  submitted: Ref<boolean>
  problems: Ref<FieldProblem[]>
  claims: Map<number, Claim>
  locals: Map<number, FieldProblem>
  /** The problems the entry had when the form opened: shown at once, since nothing the operator does here caused them. */
  initial: Set<string>
  /**
   * Every rule group and rule-set group by name, one namespace, from every source (the edited
   * one's previous version excluded). A listener's `rules` names the policy groups among them
   * (`rule_group`); a `{rule_source_group}` condition the rule-set groups (`rule_source_group`).
   */
  ruleGroups: Map<string, Obj>
  /** Every DNS group by name, from every source (the edited one's previous version excluded). */
  dnsGroups: Map<string, Obj>
  /** Every client group by name, from every source (the edited one's previous version excluded): what an exit's members can name. */
  clientGroups: Map<string, Obj>
  /** Every TUN entry, from every source, keyed by its row: fake IP checks their addresses. */
  tuns: Map<string, Obj>
  /**
   * Every certificate source by name, from every source (the edited one's previous version
   * excluded): what a TLS target's or `quic_settings`' identity can name. Null when the page
   * gives none, so a form opened on its own doesn't flag every source as unknown.
   */
  certificateSources: Map<string, Obj> | null
  /** Every PEM entry's name, from every source: offered in certificate and key fields. */
  pems: string[]
  /** What each PEM holds, so a certificate field offers certificates and a key field keys. */
  pemHolds: Map<string, PemHolds>
  /** Every server entry, from every source: an ACME source's listen addresses and domains are checked against them. */
  servers: Obj[]
  /** The hub's config and data dirs (`/status` `dirs`), where relative paths resolve; null when unknown. */
  dirs: HubDirs | null
  /**
   * `global_settings.default_dns` from whichever source holds it (spec 28 B4): what a listener or
   * TUN with no `dns` of its own inherits (validate.rs:315-321 at v0.3.7). Undefined when unset.
   */
  defaultDns: unknown
  /**
   * `global_settings.rule_cache_dir` from whichever source holds it: null when none is set,
   * undefined when the page doesn't say. A remote rule-set source is offered only with one
   * (spec 28 B11).
   */
  ruleCacheDir: string | null | undefined
  /** What the form only warns about (shoes accepts it): shown beside the field, never blocking a save. */
  warnings: Ref<FieldProblem[]>
}

/** The entries a form looks across, from every source; whatever a caller leaves out is empty. */
export interface FormEntries {
  ruleGroups?: Map<string, Obj>
  dnsGroups?: Map<string, Obj>
  clientGroups?: Map<string, Obj>
  tuns?: Map<string, Obj>
  certificateSources?: Map<string, Obj>
  pems?: string[]
  pemHolds?: Map<string, PemHolds>
  servers?: Obj[]
  dirs?: HubDirs | null
  defaultDns?: unknown
  ruleCacheDir?: string | null
}

export { problemId } from '../../forms/rules'

const KEY: InjectionKey<FormContext> = Symbol('entry-form')

export function provideForm(root: Schema, side: Side, groups: FormEntries = {}): FormContext {
  const ctx: FormContext = {
    root,
    side,
    ruleGroups: groups.ruleGroups ?? new Map(),
    dnsGroups: groups.dnsGroups ?? new Map(),
    clientGroups: groups.clientGroups ?? new Map(),
    tuns: groups.tuns ?? new Map(),
    certificateSources: groups.certificateSources ?? null,
    pems: groups.pems ?? [],
    pemHolds: groups.pemHolds ?? new Map(),
    servers: groups.servers ?? [],
    dirs: groups.dirs ?? null,
    defaultDns: groups.defaultDns ?? undefined,
    ruleCacheDir: groups.ruleCacheDir,
    submitted: shallowRef(false),
    problems: shallowRef([]),
    warnings: shallowRef([]),
    claims: reactive(new Map()),
    locals: reactive(new Map()),
    initial: new Set(),
  }
  provide(KEY, ctx)
  return ctx
}

export function useForm(): FormContext {
  const ctx = inject(KEY)
  if (!ctx) throw new Error('form controls must sit inside EntryForm')
  return ctx
}

let nextId = 0

const matches = (claim: Claim, p: FieldProblem) =>
  claim.paths.some((path) => p.path === path || (claim.deep && p.path.startsWith(`${path}.`)))

/**
 * Registers a control as the place that shows the problems at `path()` (one path or several,
 * and below them when `deep`), and lets it report problems of its own, such as a YAML syntax
 * error. The paths compared are built from segments the control holds; a problem path is never
 * split. `shown()` holds back a new problem until the control is touched or the form is
 * submitted, so a freshly added target doesn't open covered in "required".
 */
export function useProblems(path: () => string | string[], deep = false) {
  const ctx = inject(KEY, null)
  // A control mounted on its own (in a test, or a future page) simply has no problems.
  if (!ctx) {
    return {
      at: (): FieldProblem[] => [],
      shown: (): FieldProblem[] => [],
      touch: () => {},
      report: (_p: Omit<FieldProblem, 'path'> | null) => {},
      submitted: shallowRef(false),
    }
  }
  const touched = shallowRef(false)
  const id = ++nextId
  const list = () => {
    const p = path()
    return Array.isArray(p) ? p : [p]
  }
  const claim = reactive<Claim>({ paths: list(), deep })
  ctx.claims.set(id, claim)
  // Parents pass fresh segment arrays on every render: only a real change of path may reach
  // the claim, or every reader of the claims (the form's unclaimed list) re-renders for nothing.
  watchEffect(
    () => {
      const next = list()
      const now = toRaw(claim).paths
      if (next.length !== now.length || next.some((p, i) => p !== now[i])) claim.paths = next
    },
    { flush: 'sync' },
  )
  const at = () => ctx.problems.value.filter((p) => matches(claim, p))
  const shown = () => {
    const all = at()
    if (touched.value || ctx.submitted.value) return all
    return all.filter((p) => ctx.initial.has(problemId(p)))
  }
  const touch = () => {
    touched.value = true
  }
  const report = (p: Omit<FieldProblem, 'path'> | null) => {
    if (p) ctx.locals.set(id, { ...p, path: claim.paths[0] ?? '' })
    else ctx.locals.delete(id)
  }
  onScopeDispose(() => {
    ctx.claims.delete(id)
    ctx.locals.delete(id)
  })
  return { at, shown, touch, report, submitted: ctx.submitted }
}

/** The problems no control claims, so the form can list them on their own. */
export function unclaimed(ctx: FormContext): FieldProblem[] {
  const claims = [...ctx.claims.values()]
  return ctx.problems.value.filter((p) => !claims.some((c) => matches(c, p)))
}
