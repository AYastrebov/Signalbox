//! `/api/v1/config*`: thin HTTP adapters over the apply pipeline.

use axum::Json;
use axum::Router;
use axum::extract::rejection::JsonRejection;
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
use crate::panel_config::{ApplyOutcome, ApplyResult, Problem, store};

/// The embedded JSON Schema; Task 8 swaps this for `include_str!`.
const SCHEMA: &str = "{}";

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
    let view = state.pipeline.view().await?;
    let etag = format!("\"{}\"", view.live.as_ref().map_or(0, |l| l.id));
    let mut res = Json(view).into_response();
    res.headers_mut().insert(
        header::ETAG,
        HeaderValue::from_str(&etag).expect("digits and quotes"),
    );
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
    let result = state.pipeline.check(&body.custom_yaml).await?;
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
    Fixed(&'static str),
}

async fn finish(
    state: &AppState,
    actor: &str,
    audit: Audit,
    result: Result<ApplyResult, ApplyError>,
) -> Result<Response, ApiError> {
    let res = match result {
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
    let action = match (audit, res.outcome) {
        (_, ApplyOutcome::Unchanged) => None,
        (Audit::Fixed(a), _) => Some(a),
        (Audit::Outcome, ApplyOutcome::Applied) => Some("config_applied"),
        (Audit::Outcome, ApplyOutcome::Unconfirmed) => Some("config_unconfirmed"),
        (Audit::Outcome, ApplyOutcome::Rejected) => Some("config_rejected"),
        (Audit::Outcome, ApplyOutcome::CheckFailed) => Some("config_check_failed"),
        (Audit::Outcome, ApplyOutcome::FailedRestored) => Some("config_failed_restored"),
        (Audit::Outcome, _) => None,
    };
    if let Some(action) = action {
        let detail = match &res.revision {
            Some(r) => format!("rev={}", r.id),
            None => "rev=none".to_string(),
        };
        accounts::audit(&state.db, actor, action, &detail, accounts::now_secs()).await?;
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
    let expected_live = if_match(&headers)?;
    let body = json_body(body)?;
    let result = state
        .pipeline
        .apply(ApplyRequest {
            custom_yaml: body.custom_yaml,
            message: body.message.unwrap_or_default(),
            actor: session.username.clone(),
            expected_live,
            urgency: Urgency::Now,
            restored_from: None,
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
    Query(q): Query<ListQuery>,
) -> Result<Response, ApiError> {
    let list = store::list_revisions(&state.db, q.before, q.limit.unwrap_or(DEFAULT_LIMIT)).await?;
    Ok(no_store(Json(list).into_response()))
}

async fn get_revision(
    _s: Session,
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Response, ApiError> {
    let rev = store::get_revision(&state.db, id)
        .await?
        .ok_or(ApiError::ApiNotFound)?;
    Ok(no_store(Json(rev).into_response()))
}

async fn restore(
    session: Session,
    State(state): State<AppState>,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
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
        })
        .await;
    finish(
        &state,
        &session.username,
        Audit::Fixed("config_restored"),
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
    finish(&state, &session.username, Audit::Fixed(action), result).await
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
