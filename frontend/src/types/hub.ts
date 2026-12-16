// The hub's API types for the panel (spec 30). They come from hub.generated.ts, which
// tools/gen-hub-types.mjs writes from schema/hub-openapi.json, the document the hub's own
// handlers describe. A change on the hub regenerates that file (`npm run gen:hub-types`); a field
// the panel relies on that changed then fails the type-check where it's used.
//
// Names here are the panel's. Where the panel needs more than the document says, it narrows here:
// an entry is free-form JSON on the wire (`unknown`), and the forms read it as an object.

import type * as Hub from './hub.generated'

export type Outcome = Hub.Outcome
/** What an apply request can report: a stored outcome, or `unchanged` (no revision made). */
export type ApplyOutcome = Hub.ApplyOutcome
export type ProblemSource = Hub.ProblemSource
export type Problem = Hub.Problem
export type ImpactKind = Hub.ImpactKind
/**
 * `downloads`: the apply downloads a remote rule-set source shoes has no cached copy of (spec 28
 * B11). Absent from a hub older than the field.
 */
export type Impact = Hub.Impact
/** A hand edit of panel.shoes.yaml: the file as the panel wrote it, and as it is on disk. */
export type DriftView = Hub.DriftView
export type RevisionSummary = Hub.RevisionSummary
export type CheckResult = Hub.CheckResult
export type ApplyResult = Hub.ApplyResult
export type ConfigStatus = Hub.ConfigStatus
export type ShoesStatus = Hub.ShoesStatus
/** Until when a certificate is valid, and why its last renewal failed (spec 36). */
export type Certificate = Hub.Certificate
export type CertificateList = Hub.CertificateList
export type CertificateSummary = Hub.CertificateSummary

/** How much shoes logs (spec 36). */
export type LogLevel = Hub.LogLevel
export type LogLevelSetting = Hub.LogLevelSetting
/** What shoes wrote before the Logs page opened. */
export type RecentLine = Hub.RecentLine
export type RecentLogs = Hub.RecentLogs
/** How shoes last stopped by itself. */
export type LastExit = Hub.LastExit

/** A form-managed row (sidecar/src/panel_config/managed.rs). */
export type ManagedEntry = Omit<Hub.ManagedEntry, 'entry'> & { entry: Record<string, unknown> }

export type Revision = Omit<Hub.Revision, 'managed'> & {
  /** The form-managed rows as they were at this revision. */
  managed: ManagedEntry[]
}

/** The editor's state; `main_yaml` shows the controller secret as `••••••`. */
export type ConfigView = Omit<Hub.ConfigView, 'managed'> & {
  /** The live revision's managed rows; empty without one. */
  managed: ManagedEntry[]
}

/** One share link of a listener (spec 29; the hub's `share.rs`). A link is a credential. */
export type ShareLink = Hub.Link
/** A credential the hub has no link for, with a stable reason code. */
export type ShareUnsupported = Hub.Unsupported
export type ShareResult = Hub.Shared
/** One client's config file (spec 32). It holds the client's private key. */
export type ClientConfig = Hub.ClientConfig

/** A WireGuard listener's client (spec 32): a peer, with the name the hub keeps for it. */
export type WireguardClient = Hub.WireguardClient
export type WireguardClientList = Hub.WireguardClientList
/** A listener with one more client, to apply as an entry. */
export type ImportedClient = Hub.ImportedClient
export type PreparedClient = Omit<Hub.PreparedClient, 'entry'> & { entry: Record<string, unknown> }

/** A person with access to every shared listener (spec 31). */
export type User = Hub.User
export type UserList = Hub.UserList
/** How much a user may move (stage 3), and what is used of it. */
export type Quota = Hub.Quota
export type QuotaLimit = Hub.QuotaLimit
export type BulkChange = Hub.BulkChange
/** A listener shared with users. */
export type SharedListener = Hub.SharedListener
/** What users moved (stage 2). */
export type Usage = Hub.Usage
export type UserUsage = Hub.UserUsage
export type Traffic = Hub.Traffic
/** Sharing a listener with users, or stopping. */
export type Sharing = Hub.SharingBody

export type EntrySource = Hub.EntrySource

/** One row of `GET entries`, in render order. Only panel rows have an id. */
export type EntryRow = Omit<Hub.EntryRow, 'entry'> & {
  /** `null` for an item JSON can't hold; it can't be adopted. */
  entry: Record<string, unknown> | null
}

export type EntriesView = Omit<Hub.EntryList, 'rows'> & { rows: EntryRow[] }

/** The generators' `kind` (a path segment, so not in the schemas). */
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

/** The versions `POST generate/amnezia-params` makes a block for (sidecar/src/amnezia.rs). */
export type AmneziaVersion = '2.0' | '3.1'

/** `POST generate/acme-terms` (sidecar/src/acme_terms.rs): the directory's `meta.termsOfService`, if it has one. */
export interface AcmeTerms {
  terms_of_service: string | null
}

/** Where the hub keeps shoes' config and its own data (`/status` `dirs`); absolute paths. */
export type HubDirs = Hub.HubDirs
