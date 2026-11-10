//! Config model for the apply pipeline: shared JSON shapes and the rendering
//! of `panel.shoes.yaml` from the stored custom text.

pub mod adopt;
mod check;
mod confirm;
mod disk;
mod files;
pub mod impact;
pub mod managed;
pub mod names;
pub mod pipeline;
mod remote;
pub mod render;
pub mod store;

use serde::{Deserialize, Serialize};

use managed::ManagedEntry;

/// What happened to a revision after it was written.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Pending,
    Applied,
    Unconfirmed,
    CheckFailed,
    Rejected,
    FailedRestored,
    Interrupted,
}

impl Outcome {
    /// The value stored in the database column.
    pub fn as_str(self) -> &'static str {
        match self {
            Outcome::Pending => "pending",
            Outcome::Applied => "applied",
            Outcome::Unconfirmed => "unconfirmed",
            Outcome::CheckFailed => "check_failed",
            Outcome::Rejected => "rejected",
            Outcome::FailedRestored => "failed_restored",
            Outcome::Interrupted => "interrupted",
        }
    }

    pub fn parse(s: &str) -> Option<Outcome> {
        Some(match s {
            "pending" => Outcome::Pending,
            "applied" => Outcome::Applied,
            "unconfirmed" => Outcome::Unconfirmed,
            "check_failed" => Outcome::CheckFailed,
            "rejected" => Outcome::Rejected,
            "failed_restored" => Outcome::FailedRestored,
            "interrupted" => Outcome::Interrupted,
            _ => return None,
        })
    }
}

/// An apply's result: a revision outcome, or `unchanged` when nothing was written.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApplyOutcome {
    Pending,
    Applied,
    Unconfirmed,
    CheckFailed,
    Rejected,
    FailedRestored,
    Interrupted,
    Unchanged,
}

impl From<Outcome> for ApplyOutcome {
    fn from(o: Outcome) -> Self {
        match o {
            Outcome::Pending => ApplyOutcome::Pending,
            Outcome::Applied => ApplyOutcome::Applied,
            Outcome::Unconfirmed => ApplyOutcome::Unconfirmed,
            Outcome::CheckFailed => ApplyOutcome::CheckFailed,
            Outcome::Rejected => ApplyOutcome::Rejected,
            Outcome::FailedRestored => ApplyOutcome::FailedRestored,
            Outcome::Interrupted => ApplyOutcome::Interrupted,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProblemSource {
    Yaml,
    Rules,
    Shoes,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Problem {
    pub source: ProblemSource,
    pub line: Option<u32>,
    pub entry: Option<u32>,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImpactKind {
    None,
    Reload,
    Restart,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Impact {
    pub kind: ImpactKind,
    pub dropped: Vec<String>,
    /// The apply downloads a remote rule source shoes has no cached copy of:
    /// it was checked without that source, and takes as long as the download.
    #[serde(default)]
    pub downloads: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RevisionSummary {
    pub id: i64,
    /// Unix seconds.
    pub created_at: i64,
    pub actor: String,
    pub message: String,
    pub outcome: Outcome,
    pub shoes_message: Option<String>,
    pub restored_from: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Revision {
    #[serde(flatten)]
    pub summary: RevisionSummary,
    pub custom_yaml: String,
    pub rendered_yaml: String,
    /// The form-managed rows, rendered ahead of the custom text.
    pub managed: Vec<ManagedEntry>,
}

/// The shoes version the embedded schema was written against.
pub const SCHEMA_VERSION: &str = "0.3.7";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConfigView {
    pub live: Option<RevisionSummary>,
    pub custom_yaml: String,
    /// The live revision's managed rows; empty without one.
    pub managed: Vec<ManagedEntry>,
    pub rendered_yaml: String,
    pub main_yaml: String,
    pub drift: bool,
    pub schema_version: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckResult {
    pub ok: bool,
    pub problems: Vec<Problem>,
    pub impact: Option<Impact>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApplyResult {
    pub outcome: ApplyOutcome,
    pub revision: Option<RevisionSummary>,
    pub problems: Vec<Problem>,
    pub shoes_message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConfigStatus {
    pub live_revision: Option<i64>,
    pub outcome: Option<Outcome>,
    pub drift: bool,
}
