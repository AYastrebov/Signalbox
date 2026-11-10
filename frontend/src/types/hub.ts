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
  /**
   * The apply downloads a remote rule-set source shoes has no cached copy of (spec 28 B11): the
   * hub checked the change without that source, and the apply takes as long as the download.
   * Absent from a hub older than the field.
   */
  downloads?: boolean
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
  /** The form-managed rows as they were at this revision. */
  managed: ManagedEntry[]
}

export interface ConfigView {
  live: RevisionSummary | null
  custom_yaml: string
  /** The live revision's managed rows; empty without one. */
  managed: ManagedEntry[]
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

/** One share link of a listener (spec 29; the hub's `share.rs`). A link is a credential. */
export interface ShareLink {
  /** Which credential of the listener it is (a target's name, a user's); empty when there is one. */
  label: string
  /** The link's scheme: `vless`, `trojan`, `hysteria2`, … */
  protocol: string
  uri: string
  /** Parameters the hub chose rather than read from the entry: `fp`, `sni`. */
  assumed: string[]
}

/** A credential the hub has no link for, with a stable reason code. */
export interface ShareUnsupported {
  label: string
  protocol: string
  reason: string
}

export interface ShareResult {
  links: ShareLink[]
  unsupported: ShareUnsupported[]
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

/** A form-managed row (sidecar/src/panel_config/managed.rs). */
export interface ManagedEntry {
  id: number
  enabled: boolean
  note: string
  entry: Record<string, unknown>
}

export type EntrySource = 'panel' | 'custom' | 'main'

/** One row of `GET entries` (sidecar/src/http/entries.rs), in render order. */
export interface EntryRow {
  /** Only panel rows have an id. */
  id?: number
  source: EntrySource
  index: number
  /** `server`, `client_group`, `unknown` (an item JSON can't hold), ... */
  kind: string
  type?: string
  name?: string
  enabled?: boolean
  note?: string
  /** `null` for an item JSON can't hold; it can't be adopted. */
  entry: Record<string, unknown> | null
}

export interface EntriesView {
  live: number | null
  rows: EntryRow[]
}

export type GenerateKind =
  | 'reality-keypair'
  | 'reality-public-key'
  | 'reality-mldsa65-keypair'
  | 'ss2022-password'
  | 'uuid'
  | 'vless-encryption'
  | 'wireguard-keypair'
  | 'wireguard-public-key'
  | 'short-id'

/** `POST generate/acme-terms` (sidecar/src/acme_terms.rs): the directory's `meta.termsOfService`, if it has one. */
export interface AcmeTerms {
  terms_of_service: string | null
}

/** Where the hub keeps shoes' config and its own data (`/status` `dirs`, sidecar/src/http/status.rs); absolute paths. */
export interface HubDirs {
  config: string
  data: string
}
