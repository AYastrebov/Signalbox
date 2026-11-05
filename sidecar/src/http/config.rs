//! `/api/v1/config*`: thin HTTP adapters over the apply pipeline.

use axum::Json;
use axum::Router;
use axum::extract::rejection::{JsonRejection, PathRejection, QueryRejection};
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde::Deserialize;
use serde_json::json;

use super::{AppState, Session};
use crate::accounts;
use crate::error::ApiError;
use crate::panel_config::pipeline::{ApplyError, ApplyRequest, DriftResolution, Urgency};
use crate::panel_config::render::validate_custom;
use crate::panel_config::{
    ApplyOutcome, ApplyResult, CheckResult, Problem, Revision, RevisionSummary, store,
};

/// The JSON Schema for the editor, written against the pinned shoes release.
const SCHEMA: &str = include_str!("../../../schema/shoes-config.v0.3.6.json");

const BODY_LIMIT: usize = 1 << 20;
const DEFAULT_LIMIT: u32 = 50;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/config", get(get_config).put(put_config))
        .route("/config/check", post(check))
        .route("/config/revisions", get(list_revisions))
        .route("/config/revisions/{id}", get(get_revision))
        .route("/config/revisions/{id}/restore", post(restore))
        .route("/config/drift/import", post(drift_import))
        .route("/config/drift/overwrite", post(drift_overwrite))
        .route("/config/schema", get(schema))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

fn no_store(mut res: Response) -> Response {
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

const REDACTED: &str = "••••••";

/// Replaces the controller secret in text that came from shoes (its stderr can
/// quote `main.yaml`).
fn scrub(text: &str, secret: &str) -> String {
    if secret.is_empty() {
        text.to_owned()
    } else {
        text.replace(secret, REDACTED)
    }
}

fn scrub_summary(s: &mut RevisionSummary, secret: &str) {
    if let Some(m) = &mut s.shoes_message {
        *m = scrub(m, secret);
    }
}

fn scrub_problems(p: &mut [Problem], secret: &str) {
    for p in p {
        p.message = scrub(&p.message, secret);
    }
}

fn scrub_apply(r: &mut ApplyResult, secret: &str) {
    if let Some(m) = &mut r.shoes_message {
        *m = scrub(m, secret);
    }
    if let Some(rev) = &mut r.revision {
        scrub_summary(rev, secret);
    }
    scrub_problems(&mut r.problems, secret);
}

fn scrub_check(r: &mut CheckResult, secret: &str) {
    scrub_problems(&mut r.problems, secret);
}

fn scrub_revision(r: &mut Revision, secret: &str) {
    scrub_summary(&mut r.summary, secret);
}

fn bad_request(e: impl std::fmt::Display) -> ApiError {
    ApiError::BadRequest(format!("Invalid request: {e}"))
}

fn json_body<T>(body: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    match body {
        Ok(Json(v)) => Ok(v),
        Err(e) if e.status() == StatusCode::PAYLOAD_TOO_LARGE => Err(ApiError::PayloadTooLarge),
        Err(e) => Err(ApiError::BadRequest(format!("Invalid request body: {e}"))),
    }
}

fn invalid(problems: Vec<Problem>) -> ApiError {
    ApiError::Unprocessable(json!({ "message": "Invalid configuration", "problems": problems }))
}

/// `If-Match: "<id>"`; `"0"` means no live revision.
fn if_match(headers: &HeaderMap) -> Result<Option<i64>, ApiError> {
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

async fn get_config(_s: Session, State(state): State<AppState>) -> Result<Response, ApiError> {
    let mut view = state.pipeline.view().await?;
    if let Some(live) = &mut view.live {
        scrub_summary(live, &state.config.controller_secret);
    }
    let etag = format!("\"{}\"", view.live.as_ref().map_or(0, |l| l.id));
    let mut res = Json(view).into_response();
    if let Ok(v) = HeaderValue::from_str(&etag) {
        res.headers_mut().insert(header::ETAG, v);
    }
    Ok(no_store(res))
}

#[derive(Deserialize)]
struct CheckBody {
    custom_yaml: String,
}

async fn check(
    _s: Session,
    State(state): State<AppState>,
    body: Result<Json<CheckBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let body = json_body(body)?;
    validate_custom(&body.custom_yaml).map_err(invalid)?;
    let mut result = state.pipeline.check(&body.custom_yaml, None).await?;
    scrub_check(&mut result, &state.config.controller_secret);
    Ok(no_store(Json(result).into_response()))
}

#[derive(Deserialize)]
struct PutBody {
    custom_yaml: String,
    message: Option<String>,
}

/// How a finished run is written to the audit log.
#[derive(Clone, Copy)]
enum Audit {
    /// `config_<outcome>`.
    Outcome,
    /// This action when applied, otherwise as `Outcome` (restores and drift
    /// resolutions).
    OnApplied(&'static str),
}

async fn finish(
    state: &AppState,
    actor: &str,
    audit: Audit,
    result: Result<ApplyResult, ApplyError>,
) -> Result<Response, ApiError> {
    let mut res = match result {
        Ok(r) => r,
        Err(ApplyError::Stale { live }) => {
            let msg = match live {
                Some(id) => format!("Someone applied revision {id} while you were editing"),
                None => "Someone changed the configuration while you were editing".to_string(),
            };
            return Err(ApiError::PreconditionFailed(
                json!({ "message": msg, "live": live }),
            ));
        }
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

async fn put_config(
    session: Session,
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<PutBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    // The body first, so an oversized body is a 413 whatever the headers.
    let body = json_body(body)?;
    let expected_live = if_match(&headers)?;
    let result = state
        .pipeline
        .apply(ApplyRequest {
            custom_yaml: body.custom_yaml,
            message: body.message.unwrap_or_default(),
            actor: session.username.clone(),
            expected_live,
            urgency: Urgency::Now,
            restored_from: None,
            // The editor changes only the custom text.
            managed: None,
        })
        .await;
    finish(&state, &session.username, Audit::Outcome, result).await
}

#[derive(Deserialize)]
struct ListQuery {
    before: Option<i64>,
    limit: Option<u32>,
}

async fn list_revisions(
    _s: Session,
    State(state): State<AppState>,
    q: Result<Query<ListQuery>, QueryRejection>,
) -> Result<Response, ApiError> {
    let Query(q) = q.map_err(bad_request)?;
    let mut list =
        store::list_revisions(&state.db, q.before, q.limit.unwrap_or(DEFAULT_LIMIT)).await?;
    for r in &mut list {
        scrub_summary(r, &state.config.controller_secret);
    }
    Ok(no_store(Json(list).into_response()))
}

async fn get_revision(
    _s: Session,
    State(state): State<AppState>,
    id: Result<Path<i64>, PathRejection>,
) -> Result<Response, ApiError> {
    let Path(id) = id.map_err(bad_request)?;
    let mut rev = store::get_revision(&state.db, id)
        .await?
        .ok_or(ApiError::ApiNotFound)?;
    scrub_revision(&mut rev, &state.config.controller_secret);
    Ok(no_store(Json(rev).into_response()))
}

async fn restore(
    session: Session,
    State(state): State<AppState>,
    id: Result<Path<i64>, PathRejection>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let Path(id) = id.map_err(bad_request)?;
    let expected_live = if_match(&headers)?;
    let rev = store::get_revision(&state.db, id)
        .await?
        .ok_or(ApiError::ApiNotFound)?;
    let result = state
        .pipeline
        .apply(ApplyRequest {
            custom_yaml: rev.custom_yaml,
            message: format!("Restored revision {id}"),
            actor: session.username.clone(),
            expected_live,
            urgency: Urgency::Now,
            restored_from: Some(id),
            // Pre-0003 revisions read back with no rows.
            managed: Some(rev.managed),
        })
        .await;
    finish(
        &state,
        &session.username,
        Audit::OnApplied("config_restored"),
        result,
    )
    .await
}

async fn resolve(
    session: Session,
    state: AppState,
    how: DriftResolution,
    action: &'static str,
) -> Result<Response, ApiError> {
    let result = state.pipeline.resolve_drift(how, &session.username).await;
    finish(&state, &session.username, Audit::OnApplied(action), result).await
}

async fn drift_import(
    session: Session,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    resolve(
        session,
        state,
        DriftResolution::Import,
        "config_drift_import",
    )
    .await
}

async fn drift_overwrite(
    session: Session,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    resolve(
        session,
        state,
        DriftResolution::Overwrite,
        "config_drift_overwrite",
    )
    .await
}

async fn schema(_s: Session) -> Response {
    let mut res = SCHEMA.to_owned().into_response();
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    res
}
