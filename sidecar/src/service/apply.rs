//! What every apply shares: scrubbing the controller secret from shoes'
//! text, and writing a finished run to the audit log.

use super::{Error, Hub};
use crate::accounts;
use crate::panel_config::pipeline::ApplyError;
use crate::panel_config::{
    ApplyOutcome, ApplyResult, CheckResult, Problem, Revision, RevisionSummary,
};

pub const REDACTED: &str = "••••••";

/// Replaces the controller secret in text that came from shoes (its stderr can
/// quote `main.yaml`).
pub fn scrub(text: &str, secret: &str) -> String {
    if secret.is_empty() {
        text.to_owned()
    } else {
        text.replace(secret, REDACTED)
    }
}

pub fn scrub_summary(s: &mut RevisionSummary, secret: &str) {
    if let Some(m) = &mut s.shoes_message {
        *m = scrub(m, secret);
    }
}

pub fn scrub_problems(p: &mut [Problem], secret: &str) {
    for p in p {
        p.message = scrub(&p.message, secret);
    }
}

pub fn scrub_apply(r: &mut ApplyResult, secret: &str) {
    if let Some(m) = &mut r.shoes_message {
        *m = scrub(m, secret);
    }
    if let Some(rev) = &mut r.revision {
        scrub_summary(rev, secret);
    }
    scrub_problems(&mut r.problems, secret);
}

pub fn scrub_check(r: &mut CheckResult, secret: &str) {
    scrub_problems(&mut r.problems, secret);
}

pub fn scrub_revision(r: &mut Revision, secret: &str) {
    scrub_summary(&mut r.summary, secret);
}

/// How a finished run is written to the audit log.
#[derive(Clone, Copy)]
pub enum Audit {
    /// `config_<outcome>`.
    Outcome,
    /// This action when applied, otherwise as `Outcome` (restores and drift
    /// resolutions).
    OnApplied(&'static str),
    /// `config_reloaded`, or `config_reload_<outcome>`: a reload without a
    /// revision (`POST config/reload`).
    Reload,
}

/// The audit action for an outcome, if it is audited (`Unchanged` isn't).
fn action(audit: Audit, outcome: ApplyOutcome) -> Option<&'static str> {
    match (audit, outcome) {
        (_, ApplyOutcome::Unchanged) => None,
        (Audit::Reload, ApplyOutcome::Applied) => Some("config_reloaded"),
        (Audit::Reload, ApplyOutcome::Unconfirmed) => Some("config_reload_unconfirmed"),
        (Audit::Reload, ApplyOutcome::Rejected) => Some("config_reload_rejected"),
        (Audit::Reload, ApplyOutcome::CheckFailed) => Some("config_reload_check_failed"),
        (Audit::Reload, ApplyOutcome::FailedRestored) => Some("config_reload_failed"),
        (Audit::Reload, _) => None,
        (Audit::OnApplied(a), ApplyOutcome::Applied) => Some(a),
        (_, ApplyOutcome::Applied) => Some("config_applied"),
        (_, ApplyOutcome::Unconfirmed) => Some("config_unconfirmed"),
        (_, ApplyOutcome::Rejected) => Some("config_rejected"),
        (_, ApplyOutcome::CheckFailed) => Some("config_check_failed"),
        (_, ApplyOutcome::FailedRestored) => Some("config_failed_restored"),
        (_, _) => None,
    }
}

/// A finished run, scrubbed and audited as `actor`. A run that didn't start
/// (stale, invalid, drift) is the error it carries.
pub async fn record(
    hub: Hub<'_>,
    actor: &str,
    audit: Audit,
    result: Result<ApplyResult, ApplyError>,
) -> Result<ApplyResult, Error> {
    let mut res = result?;
    scrub_apply(&mut res, hub.controller_secret);
    if let Some(action) = action(audit, res.outcome) {
        let detail = match &res.revision {
            Some(r) => format!("rev={}", r.id),
            None => "rev=none".to_string(),
        };
        // The apply has committed; a failed audit row must not turn it into an error.
        if let Err(e) = accounts::audit(hub.db, actor, action, &detail, accounts::now_secs()).await
        {
            eprintln!("audit write failed for {action}: {e:#}");
        }
    }
    Ok(res)
}
