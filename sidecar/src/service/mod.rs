//! The hub's operations below HTTP (spec 30): what a route does, minus
//! headers, bodies and status codes, so the HTTP handlers and the MCP tools
//! share one place for each rule. Nothing here knows about axum.

pub mod apply;
pub mod clients;
pub mod config;
pub mod entries;
pub mod reads;
pub mod usage;
pub mod users;

use crate::db::Db;
use crate::panel_config::Problem;
use crate::panel_config::pipeline::{ApplyError, Pipeline};

/// What an operation needs from the hub. Borrowed from the HTTP state (or
/// the MCP server's) for one call.
#[derive(Clone, Copy)]
pub struct Hub<'a> {
    pub db: &'a Db,
    pub pipeline: &'a Pipeline,
    /// The controller secret, scrubbed from anything shoes says.
    pub controller_secret: &'a str,
}

/// Why an operation didn't run. Each caller words it its own way: HTTP as a
/// status and `{message}`, MCP as a tool error.
#[derive(Debug)]
pub enum Error {
    /// No such row or item.
    NotFound,
    /// The request is understood but can't be done (`{message}`).
    Unprocessable(String),
    /// The desired state doesn't parse or check (`{message, problems}`).
    Invalid(Vec<Problem>),
    /// The edit was based on a revision that is no longer live.
    Stale {
        live: Option<i64>,
    },
    /// `panel.shoes.yaml` was changed outside the panel.
    Drift,
    /// A drift resolution with no drift.
    NoDrift,
    Internal(anyhow::Error),
}

impl From<anyhow::Error> for Error {
    fn from(e: anyhow::Error) -> Self {
        Error::Internal(e)
    }
}

impl From<ApplyError> for Error {
    fn from(e: ApplyError) -> Self {
        match e {
            ApplyError::Stale { live } => Error::Stale { live },
            ApplyError::Invalid(p) => Error::Invalid(p),
            ApplyError::Drift => Error::Drift,
            ApplyError::NoDrift => Error::NoDrift,
            ApplyError::Internal(e) => Error::Internal(e),
        }
    }
}

impl Error {
    /// The message a caller shows for a stale edit.
    pub fn stale_message(live: Option<i64>) -> String {
        match live {
            Some(id) => format!("Someone applied revision {id} while you were editing"),
            None => "Someone changed the configuration while you were editing".to_string(),
        }
    }
}
