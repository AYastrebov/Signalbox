//! What the apply routes share: `If-Match`, request bodies, scrubbing the
//! controller secret from shoes' text, and mapping an apply's result to HTTP.

use axum::Json;
use axum::body::Bytes;
use axum::extract::rejection::{BytesRejection, JsonRejection};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::de::DeserializeOwned;
use serde_json::json;

use super::AppState;
use crate::accounts;
use crate::error::ApiError;
use crate::panel_config::pipeline::ApplyError;
use crate::panel_config::{
    ApplyOutcome, ApplyResult, CheckResult, Problem, Revision, RevisionSummary,
};

pub(super) const BODY_LIMIT: usize = 1 << 20;

pub(super) fn no_store(mut res: Response) -> Response {
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

pub(super) const REDACTED: &str = "••••••";

/// Replaces the controller secret in text that came from shoes (its stderr can
/// quote `main.yaml`).
pub(super) fn scrub(text: &str, secret: &str) -> String {
    if secret.is_empty() {
        text.to_owned()
    } else {
        text.replace(secret, REDACTED)
    }
}

pub(super) fn scrub_summary(s: &mut RevisionSummary, secret: &str) {
    if let Some(m) = &mut s.shoes_message {
        *m = scrub(m, secret);
    }
}

pub(super) fn scrub_problems(p: &mut [Problem], secret: &str) {
    for p in p {
        p.message = scrub(&p.message, secret);
    }
}

pub(super) fn scrub_apply(r: &mut ApplyResult, secret: &str) {
    if let Some(m) = &mut r.shoes_message {
        *m = scrub(m, secret);
    }
    if let Some(rev) = &mut r.revision {
        scrub_summary(rev, secret);
    }
    scrub_problems(&mut r.problems, secret);
}

pub(super) fn scrub_check(r: &mut CheckResult, secret: &str) {
    scrub_problems(&mut r.problems, secret);
}

pub(super) fn scrub_revision(r: &mut Revision, secret: &str) {
    scrub_summary(&mut r.summary, secret);
}

pub(super) fn bad_request(e: impl std::fmt::Display) -> ApiError {
    ApiError::BadRequest(format!("Invalid request: {e}"))
}

pub(super) fn json_body<T>(body: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    match body {
        Ok(Json(v)) => Ok(v),
        Err(e) if e.status() == StatusCode::PAYLOAD_TOO_LARGE => Err(ApiError::PayloadTooLarge),
        Err(e) => Err(ApiError::BadRequest(format!("Invalid request body: {e}"))),
    }
}

pub(super) fn invalid(problems: Vec<Problem>) -> ApiError {
    ApiError::Unprocessable(json!({ "message": "Invalid configuration", "problems": problems }))
}

/// `If-Match: "<id>"`; `"0"` means no live revision.
pub(super) fn if_match(headers: &HeaderMap) -> Result<Option<i64>, ApiError> {
    let raw = headers
        .get(header::IF_MATCH)
        .ok_or_else(|| ApiError::PreconditionRequired("If-Match required".into()))?;
    let bad = || ApiError::BadRequest("Malformed If-Match".into());
    let text = raw.to_str().map_err(|_| bad())?.trim();
    let id: i64 = text
        .strip_prefix('"')
        .and_then(|t| t.strip_suffix('"'))
        .and_then(|t| t.parse().ok())
        .filter(|id| *id >= 0)
        .ok_or_else(bad)?;
    Ok((id != 0).then_some(id))
}

/// How a finished run is written to the audit log.
#[derive(Clone, Copy)]
pub(super) enum Audit {
    /// `config_<outcome>`.
    Outcome,
    /// This action when applied, otherwise as `Outcome` (restores and drift
    /// resolutions).
    OnApplied(&'static str),
    /// `config_reloaded`, or `config_reload_<outcome>`: a reload without a
    /// revision (`POST config/reload`).
    Reload,
}

pub(super) async fn finish(
    state: &AppState,
    actor: &str,
    audit: Audit,
    result: Result<ApplyResult, ApplyError>,
) -> Result<Response, ApiError> {
    let mut res = match result {
        Ok(r) => r,
        Err(ApplyError::Stale { live }) => return Err(stale(live)),
        Err(ApplyError::Invalid(p)) => return Err(invalid(p)),
        Err(ApplyError::Drift) => {
            return Err(ApiError::Locked(
                "panel.shoes.yaml was changed outside the panel".into(),
            ));
        }
        Err(ApplyError::NoDrift) => {
            return Err(ApiError::Conflict(json!({ "message": "No drift" })));
        }
        Err(ApplyError::Internal(e)) => return Err(ApiError::Internal(e)),
    };
    scrub_apply(&mut res, &state.config.controller_secret);
    let action = match (audit, res.outcome) {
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
    };
    if let Some(action) = action {
        let detail = match &res.revision {
            Some(r) => format!("rev={}", r.id),
            None => "rev=none".to_string(),
        };
        // The apply has committed; a failed audit row must not turn it into a 500.
        if let Err(e) =
            accounts::audit(&state.db, actor, action, &detail, accounts::now_secs()).await
        {
            eprintln!("audit write failed for {action}: {e:#}");
        }
    }
    let status = match res.outcome {
        ApplyOutcome::Applied | ApplyOutcome::Unchanged => StatusCode::OK,
        ApplyOutcome::Unconfirmed => StatusCode::ACCEPTED,
        _ => StatusCode::CONFLICT,
    };
    Ok(no_store((status, Json(res)).into_response()))
}

/// A JSON body that may be left out: no body reads as `T::default()`.
pub(super) fn optional_json_body<T: DeserializeOwned + Default>(
    body: Result<Bytes, BytesRejection>,
) -> Result<T, ApiError> {
    let bytes = match body {
        Ok(b) => b,
        Err(e) if e.status() == StatusCode::PAYLOAD_TOO_LARGE => {
            return Err(ApiError::PayloadTooLarge);
        }
        Err(e) => return Err(ApiError::BadRequest(format!("Invalid request body: {e}"))),
    };
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(T::default());
    }
    serde_json::from_slice(&bytes)
        .map_err(|e| ApiError::BadRequest(format!("Invalid request body: {e}")))
}

/// 412 for an edit based on a revision that is no longer live.
pub(super) fn stale(live: Option<i64>) -> ApiError {
    let msg = match live {
        Some(id) => format!("Someone applied revision {id} while you were editing"),
        None => "Someone changed the configuration while you were editing".to_string(),
    };
    ApiError::PreconditionFailed(json!({ "message": msg, "live": live }))
}
