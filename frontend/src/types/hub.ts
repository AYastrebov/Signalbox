// TypeScript mirrors of the hub's config API (sidecar/src/panel_config/mod.rs,
// serde snake_case). Keep the names in step with the Rust side.

export type Outcome =
  | 'pending'
  | 'applied'
  | 'unconfirmed'
  | 'check_failed'
  | 'rejected'
  | 'failed_restored'
  | 'interrupted'

/** What an apply request can report: a stored outcome, or `unchanged` (no revision made). */
export type ApplyOutcome = Outcome | 'unchanged'

export type ProblemSource = 'yaml' | 'rules' | 'shoes'

export interface Problem {
  source: ProblemSource
  line: number | null
  entry: number | null
  message: string
}

export type ImpactKind = 'none' | 'reload' | 'restart'

export interface Impact {
  kind: ImpactKind
  dropped: string[]
}

export interface RevisionSummary {
  id: number
  /** Unix seconds. */
  created_at: number
  actor: string
  message: string
  outcome: Outcome
  shoes_message: string | null
  restored_from: number | null
}

export interface Revision extends RevisionSummary {
  custom_yaml: string
  rendered_yaml: string
}

export interface ConfigView {
  live: RevisionSummary | null
  custom_yaml: string
  rendered_yaml: string
  /** The controller secret shows as `••••••`. */
  main_yaml: string
  drift: boolean
  schema_version: string
}

export interface CheckResult {
  ok: boolean
  problems: Problem[]
  impact: Impact | null
}

export interface ApplyResult {
  outcome: ApplyOutcome
  revision: RevisionSummary | null
  problems: Problem[]
  shoes_message: string | null
}

export interface ConfigStatus {
  live_revision: number | null
  outcome: Outcome | null
  drift: boolean
}
