//! `/api/v1/config*`: thin HTTP adapters over the apply pipeline.

use axum::Json;
use axum::Router;
use axum::extract::rejection::{JsonRejection, PathRejection, QueryRejection};
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde::Deserialize;

use super::apply_response::{
    Audit, BODY_LIMIT, bad_request, finish, if_match, invalid, json_body, no_store, scrub_check,
    scrub_revision, scrub_summary,
};
use super::{AppState, Reads, ReadsSecrets, Writes};
use crate::error::ApiError;
use crate::panel_config::pipeline::{ApplyRequest, DriftResolution, Urgency};
use crate::panel_config::render::validate_custom;
use crate::panel_config::store;
use crate::service::reads;

/// The JSON Schema for the editor, written against the pinned shoes release.
const SCHEMA: &str = include_str!("../../../schema/shoes-config.v0.3.7.json");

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
        .route("/config/reload", post(reload))
        .route("/config/schema", get(schema))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

/// The editor's state; a read token gets the text and rows masked.
async fn get_config(a: Reads, State(state): State<AppState>) -> Result<Response, ApiError> {
    let mut view = state.pipeline.view().await?;
    if let Some(live) = &mut view.live {
        scrub_summary(live, &state.config.controller_secret);
    }
    if !a.sees_secrets() {
        let secrets = reads::live_secrets(state.hub()).await?;
        reads::mask_view(&mut view, &secrets);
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
    _a: ReadsSecrets,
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

async fn put_config(
    actor: Writes,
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
            actor: actor.audit_name(),
            expected_live,
            urgency: Urgency::Now,
            restored_from: None,
            // The editor changes only the custom text.
            managed: None,
        })
        .await;
    finish(&state, &actor.audit_name(), Audit::Outcome, result).await
}

/// Reloads shoes on the live file, for files it reads that the hub doesn't
/// write (rule sets, PEM paths). No revision; audited as `config_reloaded`.
async fn reload(
    actor: Writes,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let expected_live = if_match(&headers)?;
    let result = state.pipeline.reload(expected_live).await;
    finish(&state, &actor.audit_name(), Audit::Reload, result).await
}

#[derive(Deserialize)]
struct ListQuery {
    before: Option<i64>,
    limit: Option<u32>,
}

async fn list_revisions(
    a: Reads,
    State(state): State<AppState>,
    q: Result<Query<ListQuery>, QueryRejection>,
) -> Result<Response, ApiError> {
    let Query(q) = q.map_err(bad_request)?;
    let mut list =
        store::list_revisions(&state.db, q.before, q.limit.unwrap_or(DEFAULT_LIMIT)).await?;
    for r in &mut list {
        scrub_summary(r, &state.config.controller_secret);
    }
    if !a.sees_secrets() {
        let secrets = reads::live_secrets(state.hub()).await?;
        list.iter_mut()
            .for_each(|r| reads::mask_summary(r, &secrets));
    }
    Ok(no_store(Json(list).into_response()))
}

async fn get_revision(
    a: Reads,
    State(state): State<AppState>,
    id: Result<Path<i64>, PathRejection>,
) -> Result<Response, ApiError> {
    let Path(id) = id.map_err(bad_request)?;
    let mut rev = store::get_revision(&state.db, id)
        .await?
        .ok_or(ApiError::ApiNotFound)?;
    scrub_revision(&mut rev, &state.config.controller_secret);
    if !a.sees_secrets() {
        let secrets = reads::live_secrets(state.hub()).await?;
        reads::mask_revision(&mut rev, &secrets);
    }
    Ok(no_store(Json(rev).into_response()))
}

async fn restore(
    actor: Writes,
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
            actor: actor.audit_name(),
            expected_live,
            urgency: Urgency::Now,
            restored_from: Some(id),
            // Pre-0003 revisions read back with no rows.
            managed: Some(rev.managed),
        })
        .await;
    finish(
        &state,
        &actor.audit_name(),
        Audit::OnApplied("config_restored"),
        result,
    )
    .await
}

async fn resolve(
    actor: Writes,
    state: AppState,
    how: DriftResolution,
    action: &'static str,
) -> Result<Response, ApiError> {
    let result = state.pipeline.resolve_drift(how, &actor.audit_name()).await;
    finish(
        &state,
        &actor.audit_name(),
        Audit::OnApplied(action),
        result,
    )
    .await
}

async fn drift_import(actor: Writes, State(state): State<AppState>) -> Result<Response, ApiError> {
    resolve(actor, state, DriftResolution::Import, "config_drift_import").await
}

async fn drift_overwrite(
    actor: Writes,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    resolve(
        actor,
        state,
        DriftResolution::Overwrite,
        "config_drift_overwrite",
    )
    .await
}

async fn schema(_a: Reads) -> Response {
    let mut res = SCHEMA.to_owned().into_response();
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    res
}
