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
use crate::error::ApiError;
use crate::panel_config::pipeline::ApplyError;
use crate::panel_config::{ApplyOutcome, ApplyResult, Problem};
use crate::service::Error;
use crate::service::apply::record;

pub(super) const BODY_LIMIT: usize = 1 << 20;

pub(super) fn no_store(mut res: Response) -> Response {
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

pub(super) use crate::service::apply::{Audit, scrub_check, scrub_revision, scrub_summary};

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

/// A finished apply, as `PUT config` answers it: 200, 202 when shoes didn't
/// confirm in time, 409 otherwise.
pub(super) fn applied(res: ApplyResult) -> Response {
    let status = match res.outcome {
        ApplyOutcome::Applied | ApplyOutcome::Unchanged => StatusCode::OK,
        ApplyOutcome::Unconfirmed => StatusCode::ACCEPTED,
        _ => StatusCode::CONFLICT,
    };
    no_store((status, Json(res)).into_response())
}

pub(super) async fn finish(
    state: &AppState,
    actor: &str,
    audit: Audit,
    result: Result<ApplyResult, ApplyError>,
) -> Result<Response, ApiError> {
    Ok(applied(record(state.hub(), actor, audit, result).await?))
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
    ApiError::PreconditionFailed(json!({ "message": Error::stale_message(live), "live": live }))
}

impl From<Error> for ApiError {
    fn from(e: Error) -> Self {
        match e {
            Error::NotFound => ApiError::ApiNotFound,
            Error::Unprocessable(message) => ApiError::Unprocessable(json!({ "message": message })),
            Error::Invalid(p) => invalid(p),
            Error::Stale { live } => stale(live),
            Error::Drift => {
                ApiError::Locked("panel.shoes.yaml was changed outside the panel".into())
            }
            Error::NoDrift => ApiError::Conflict(json!({ "message": "No drift" })),
            Error::Internal(e) => ApiError::Internal(e),
        }
    }
}
