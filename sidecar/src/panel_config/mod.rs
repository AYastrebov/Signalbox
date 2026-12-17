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

use crate::certificates::Certificate;
use serde::{Deserialize, Serialize};

use managed::ManagedEntry;

/// What happened to a revision after it was written.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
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
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProblemSource {
    Yaml,
    Rules,
    Shoes,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
pub struct Problem {
    pub source: ProblemSource,
    #[schema(required = true)]
    pub line: Option<u32>,
    #[schema(required = true)]
    pub entry: Option<u32>,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ImpactKind {
    None,
    Reload,
    Restart,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
pub struct Impact {
    pub kind: ImpactKind,
    pub dropped: Vec<String>,
    /// The apply downloads a remote rule source shoes has no cached copy of:
    /// it was checked without that source, and takes as long as the download.
    #[serde(default)]
    pub downloads: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
pub struct RevisionSummary {
    pub id: i64,
    /// Unix seconds.
    pub created_at: i64,
    pub actor: String,
    pub message: String,
    pub outcome: Outcome,
    #[schema(required = true)]
    pub shoes_message: Option<String>,
    #[schema(required = true)]
    pub restored_from: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
pub struct Revision {
    #[serde(flatten)]
    pub summary: RevisionSummary,
    pub custom_yaml: String,
    pub rendered_yaml: String,
    /// The form-managed rows, rendered ahead of the custom text.
    pub managed: Vec<ManagedEntry>,
}

impl Revision {
    /// Users aren't in History (spec 31): the text as it was rendered without
    /// them.
    pub fn without_users(&mut self) {
        if self.managed.iter().any(|r| r.users.is_some()) {
            let rows = managed::render_managed(&self.managed);
            self.rendered_yaml = render::render(&rows, &self.custom_yaml);
        }
    }
}

/// The shoes release the embedded schema was written against: `SHOES_VERSION`
/// in `deploy/shoes-pins.env`.
pub const SCHEMA_VERSION: &str = "panel-0.3.8-6";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
pub struct ConfigView {
    #[schema(required = true)]
    pub live: Option<RevisionSummary>,
    pub custom_yaml: String,
    /// The live revision's managed rows; empty without one.
    pub managed: Vec<ManagedEntry>,
    pub rendered_yaml: String,
    pub main_yaml: String,
    pub drift: bool,
    pub schema_version: String,
}

/// What a hand edit changed: the file as the panel last wrote it, and as it
/// is on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct DriftView {
    pub written: String,
    pub on_disk: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct CheckResult {
    pub ok: bool,
    pub problems: Vec<Problem>,
    #[schema(required = true)]
    pub impact: Option<Impact>,
    /// The certificates the change is about that are outside their dates.
    /// shoes takes them, but nobody can connect by a listener that uses one.
    pub certificates: Vec<Certificate>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
pub struct ApplyResult {
    pub outcome: ApplyOutcome,
    #[schema(required = true)]
    pub revision: Option<RevisionSummary>,
    pub problems: Vec<Problem>,
    #[schema(required = true)]
    pub shoes_message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
pub struct ConfigStatus {
    #[schema(required = true)]
    pub live_revision: Option<i64>,
    #[schema(required = true)]
    pub outcome: Option<Outcome>,
    pub drift: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum UsersState {
    Done,
    Pending,
    Failed,
}

/// Whether shoes runs the users (spec 31) as they are.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct UsersApply {
    pub state: UsersState,
    /// Why not, when it failed.
    #[schema(required = true)]
    pub message: Option<String>,
}
