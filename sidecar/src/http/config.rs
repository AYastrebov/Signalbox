//! `/api/v1/config*`: thin HTTP adapters over the apply pipeline.

use axum::Json;
use axum::extract::rejection::{JsonRejection, PathRejection, QueryRejection};
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;

use super::apply_response::{
    Audit, BODY_LIMIT, applied, bad_request, finish, if_match, invalid, json_body, no_store, scrub,
    scrub_revision, scrub_summary,
};
use super::openapi::{ErrorBody, InvalidBody, StaleBody};
use super::{AppState, Reads, ReadsSecrets, Writes};
use crate::error::ApiError;
use crate::panel_config::pipeline::{ApplyRequest, DriftResolution, Urgency};
use crate::panel_config::render::validate_custom;
use crate::panel_config::store;
use crate::panel_config::{
    ApplyResult, CheckResult, ConfigView, DriftView, Revision, RevisionSummary,
};
use crate::service::config as service_config;
use crate::service::{entries, reads};
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

/// The JSON Schema for the editor, written against the pinned shoes release.
pub(super) const SCHEMA: &str = include_str!("../../../schema/shoes-config.panel-0.3.8-5.json");

const DEFAULT_LIMIT: u32 = 50;

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(get_config, put_config))
        .routes(routes!(check))
        .routes(routes!(list_revisions))
        .routes(routes!(get_revision))
        .routes(routes!(restore))
        .routes(routes!(get_drift))
        .routes(routes!(drift_import))
        .routes(routes!(drift_overwrite))
        .routes(routes!(reload))
        .routes(routes!(schema))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

/// The editor's state; a read token gets the text and rows masked.
#[utoipa::path(
    get,
    path = "/config",
    tag = "config",
    responses(
        (status = 200, description = "The editor's state. A read token gets secrets masked. `ETag` is the live revision.", body = ConfigView),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["read"]))
)]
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

#[derive(Deserialize, utoipa::ToSchema)]
struct ConfigCheckBody {
    custom_yaml: String,
}

#[utoipa::path(
    post,
    path = "/config/check",
    tag = "config",
    request_body = ConfigCheckBody,
    responses(
        (status = 200, description = "What shoes says about the text", body = CheckResult),
        (status = 422, description = "The text doesn't parse", body = InvalidBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn check(
    _a: ReadsSecrets,
    State(state): State<AppState>,
    body: Result<Json<ConfigCheckBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let body = json_body(body)?;
    validate_custom(&body.custom_yaml).map_err(invalid)?;
    let result = entries::check_custom(state.hub(), &body.custom_yaml).await?;
    Ok(no_store(Json(result).into_response()))
}

#[derive(Deserialize, utoipa::ToSchema)]
struct PutBody {
    custom_yaml: String,
    message: Option<String>,
}

#[utoipa::path(
    put,
    path = "/config",
    tag = "config",
    request_body = PutBody, params(("If-Match" = String, Header, description = "The live revision, quoted: `\"12\"`; `\"0\"` for none")),
    responses(
        (status = 200, description = "Applied, or unchanged", body = ApplyResult),
        (status = 202, description = "Not confirmed by shoes in time", body = ApplyResult),
        (status = 409, description = "Rejected by shoes or by its check, and rolled back", body = ApplyResult),
        (status = 412, description = "Not based on the live revision", body = StaleBody),
        (status = 422, description = "The desired state doesn't parse or check", body = InvalidBody),
        (status = 423, description = "panel.shoes.yaml was changed outside the panel", body = ErrorBody),
        (status = 428, description = "If-Match is missing", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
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
#[utoipa::path(
    post,
    path = "/config/reload",
    tag = "config",
    params(("If-Match" = String, Header, description = "The live revision, quoted: `\"12\"`; `\"0\"` for none")),
    responses(
        (status = 200, description = "Applied, or unchanged", body = ApplyResult),
        (status = 202, description = "Not confirmed by shoes in time", body = ApplyResult),
        (status = 409, description = "Rejected by shoes or by its check, and rolled back", body = ApplyResult),
        (status = 412, description = "Not based on the live revision", body = StaleBody),
        (status = 422, description = "The desired state doesn't parse or check", body = InvalidBody),
        (status = 423, description = "panel.shoes.yaml was changed outside the panel", body = ErrorBody),
        (status = 428, description = "If-Match is missing", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn reload(
    actor: Writes,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let expected_live = if_match(&headers)?;
    let res = service_config::reload(state.hub(), &actor.audit_name(), expected_live).await?;
    Ok(applied(res))
}

#[derive(Deserialize, utoipa::IntoParams)]
struct ListQuery {
    before: Option<i64>,
    limit: Option<u32>,
}

#[utoipa::path(
    get,
    path = "/config/revisions",
    tag = "config",
    params(ListQuery),
    responses(
        (status = 200, description = "Newest first, at most `limit` (100)", body = Vec<RevisionSummary>),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["read"]))
)]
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

#[utoipa::path(
    get,
    path = "/config/revisions/{id}",
    tag = "config",
    params(("id" = i64, Path, description = "The revision")),
    responses(
        (status = 200, description = "A read token gets secrets masked", body = Revision),
        (status = 404, description = "No such revision", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["read"]))
)]
async fn get_revision(
    a: Reads,
    State(state): State<AppState>,
    id: Result<Path<i64>, PathRejection>,
) -> Result<Response, ApiError> {
    let Path(id) = id.map_err(bad_request)?;
    let mut rev = store::get_revision(&state.db, id)
        .await?
        .ok_or(ApiError::ApiNotFound)?;
    rev.without_users();
    scrub_revision(&mut rev, &state.config.controller_secret);
    if !a.sees_secrets() {
        let secrets = reads::live_secrets(state.hub()).await?;
        reads::mask_revision(&mut rev, &secrets);
    }
    Ok(no_store(Json(rev).into_response()))
}

#[utoipa::path(
    post,
    path = "/config/revisions/{id}/restore",
    tag = "config",
    params(("id" = i64, Path, description = "The revision to restore"), ("If-Match" = String, Header, description = "The live revision, quoted")),
    responses(
        (status = 200, description = "Applied, or unchanged", body = ApplyResult),
        (status = 202, description = "Not confirmed by shoes in time", body = ApplyResult),
        (status = 409, description = "Rejected by shoes or by its check, and rolled back", body = ApplyResult),
        (status = 412, description = "Not based on the live revision", body = StaleBody),
        (status = 422, description = "The desired state doesn't parse or check", body = InvalidBody),
        (status = 423, description = "panel.shoes.yaml was changed outside the panel", body = ErrorBody),
        (status = 428, description = "If-Match is missing", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn restore(
    actor: Writes,
    State(state): State<AppState>,
    id: Result<Path<i64>, PathRejection>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let Path(id) = id.map_err(bad_request)?;
    let expected_live = if_match(&headers)?;
    let res = service_config::restore(state.hub(), &actor.audit_name(), id, expected_live).await?;
    Ok(applied(res))
}

/// What a hand edit of `panel.shoes.yaml` changed, to look at before
/// importing or overwriting it.
#[utoipa::path(
    get,
    path = "/config/drift",
    tag = "config",
    responses(
        (status = 200, description = "The file as the panel wrote it, and as it is on disk. A read token gets secrets masked.", body = DriftView),
        (status = 409, description = "The file is as the panel wrote it", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["read"]))
)]
async fn get_drift(a: Reads, State(state): State<AppState>) -> Result<Response, ApiError> {
    let Some(mut view) = state.pipeline.drift().await? else {
        return Err(crate::service::Error::NoDrift.into());
    };
    // A hand edit may have copied it from main.yaml.
    view.on_disk = scrub(&view.on_disk, &state.config.controller_secret);
    if !a.sees_secrets() {
        reads::mask_drift(&mut view);
    }
    Ok(no_store(Json(view).into_response()))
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

#[utoipa::path(
    post,
    path = "/config/drift/import",
    tag = "config",
    responses(
        (status = 200, description = "Applied, or unchanged", body = ApplyResult),
        (status = 202, description = "Not confirmed by shoes in time", body = ApplyResult),
        (status = 409, description = "Rejected by shoes or by its check, and rolled back", body = ApplyResult),
        (status = 412, description = "Not based on the live revision", body = StaleBody),
        (status = 422, description = "The desired state doesn't parse or check", body = InvalidBody),
        (status = 423, description = "panel.shoes.yaml was changed outside the panel", body = ErrorBody),
        (status = 428, description = "If-Match is missing", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn drift_import(actor: Writes, State(state): State<AppState>) -> Result<Response, ApiError> {
    resolve(actor, state, DriftResolution::Import, "config_drift_import").await
}

#[utoipa::path(
    post,
    path = "/config/drift/overwrite",
    tag = "config",
    responses(
        (status = 200, description = "Applied, or unchanged", body = ApplyResult),
        (status = 202, description = "Not confirmed by shoes in time", body = ApplyResult),
        (status = 409, description = "Rejected by shoes or by its check, and rolled back", body = ApplyResult),
        (status = 412, description = "Not based on the live revision", body = StaleBody),
        (status = 422, description = "The desired state doesn't parse or check", body = InvalidBody),
        (status = 423, description = "panel.shoes.yaml was changed outside the panel", body = ErrorBody),
        (status = 428, description = "If-Match is missing", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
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

#[utoipa::path(
    get,
    path = "/config/schema",
    tag = "config",
    responses(
        (status = 200, description = "The JSON Schema of the pinned shoes' config"),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["read"]))
)]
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
