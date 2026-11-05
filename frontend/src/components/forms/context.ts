// What every control in an entry form shares, provided by EntryForm: the schema, the side,
// the problems and who shows them, and whether the operator has tried to submit.
import { inject, onScopeDispose, provide, reactive, shallowRef, watchEffect, type InjectionKey, type Ref } from 'vue'
import type { FieldProblem } from '../../forms/rules'
import type { Side } from '../../forms/registry'
import type { Schema } from '../../lib/schema-walk'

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
}

/** A problem's identity, for comparing problems across renders. */
export const problemId = (p: FieldProblem) => `${p.path}|${p.messageKey}|${JSON.stringify(p.params ?? {})}`

const KEY: InjectionKey<FormContext> = Symbol('entry-form')

export function provideForm(root: Schema, side: Side): FormContext {
  const ctx: FormContext = {
    root,
    side,
    submitted: shallowRef(false),
    problems: shallowRef([]),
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
  watchEffect(
    () => {
      claim.paths = list()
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
