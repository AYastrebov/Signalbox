//! `/api/v1/entries*`: form-managed rows, Adopt and Edit as YAML.
//!
//! The rules live in `service::entries`; this is the HTTP shape: bodies,
//! `If-Match`, statuses and `no-store`. An edit answers exactly like
//! `PUT config`.
//!
//! `POST entries/{id}/share` (spec 29) is the one read here that isn't a
//! list: a listener's share links. A link is a credential, so nothing about
//! the request or its answer is logged or audited, and the answer is
//! `no-store`. `POST entries/share` does the same for a listener written in
//! the YAML editor, named by its item index as Adopt names it, with
//! `If-Match` so a moved text can't answer for another item.

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::rejection::{BytesRejection, JsonRejection, PathRejection};
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use serde::Deserialize;
use serde_json::Value;

use super::apply_response::{
    BODY_LIMIT, bad_request, if_match, json_body, no_store, optional_json_body,
};
use super::{AppState, Reads, ReadsSecrets, Writes};
use crate::error::ApiError;
use crate::panel_config::{ApplyOutcome, ApplyResult};
use crate::service::entries::{self, Edit, ShareTarget};
use crate::service::reads;
use crate::share::ShareRequest;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/entries", get(list).post(add))
        .route("/entries/check", post(check))
        .route("/entries/adopt", post(adopt))
        .route("/entries/share", post(share_custom))
        .route("/entries/{id}", put(replace).delete(remove))
        .route("/entries/{id}/move", post(move_to))
        .route("/entries/{id}/to-yaml", post(to_yaml))
        .route("/entries/{id}/share", post(share))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

/// Every entry; a read token gets each one's secrets masked.
async fn list(a: Reads, State(state): State<AppState>) -> Result<Response, ApiError> {
    let mut list = entries::list(state.hub()).await?;
    if !a.sees_secrets() {
        reads::mask_list(&mut list);
    }
    let live = list.live;
    let mut res = Json(list).into_response();
    if let Ok(v) = HeaderValue::from_str(&format!("\"{}\"", live.unwrap_or(0))) {
        res.headers_mut().insert(header::ETAG, v);
    }
    Ok(no_store(res))
}

/// An applied edit, as `PUT config` answers it.
fn applied(res: ApplyResult) -> Response {
    let status = match res.outcome {
        ApplyOutcome::Applied | ApplyOutcome::Unchanged => StatusCode::OK,
        ApplyOutcome::Unconfirmed => StatusCode::ACCEPTED,
        _ => StatusCode::CONFLICT,
    };
    no_store((status, Json(res)).into_response())
}

/// `If-Match` first (428 or 400 before anything else), then the edit.
async fn edit(
    state: &AppState,
    actor: &Writes,
    headers: &HeaderMap,
    edit: Edit,
) -> Result<Response, ApiError> {
    let expected = if_match(headers)?;
    let res = entries::edit(state.hub(), &actor.audit_name(), expected, edit).await?;
    Ok(applied(res))
}

#[derive(Deserialize)]
struct CheckBody {
    entry: Value,
    id: Option<u32>,
    /// With `id`, `false` checks the row turned off (the Disable review's impact).
    enabled: Option<bool>,
}

async fn check(
    _a: ReadsSecrets,
    State(state): State<AppState>,
    body: Result<Json<CheckBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let body = json_body(body)?;
    let result = entries::check(state.hub(), body.entry, body.id, body.enabled).await?;
    Ok(no_store(Json(result).into_response()))
}

#[derive(Deserialize)]
struct AddBody {
    entry: Value,
    note: Option<String>,
    position: Option<usize>,
    message: Option<String>,
}

async fn add(
    actor: Writes,
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<AddBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let b = json_body(body)?;
    let e = Edit::Add {
        entry: b.entry,
        note: b.note,
        position: b.position,
        message: b.message,
    };
    edit(&state, &actor, &headers, e).await
}

#[derive(Deserialize)]
struct ReplaceBody {
    entry: Value,
    note: Option<String>,
    enabled: Option<bool>,
    message: Option<String>,
}

fn row_id(id: Result<Path<u32>, PathRejection>) -> Result<u32, ApiError> {
    id.map(|Path(id)| id).map_err(bad_request)
}

async fn replace(
    actor: Writes,
    State(state): State<AppState>,
    id: Result<Path<u32>, PathRejection>,
    headers: HeaderMap,
    body: Result<Json<ReplaceBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let id = row_id(id)?;
    let b = json_body(body)?;
    let e = Edit::Replace {
        id,
        entry: b.entry,
        note: b.note,
        enabled: b.enabled,
        message: b.message,
    };
    edit(&state, &actor, &headers, e).await
}

#[derive(Deserialize, Default)]
struct MessageBody {
    message: Option<String>,
}

async fn remove(
    actor: Writes,
    State(state): State<AppState>,
    id: Result<Path<u32>, PathRejection>,
    headers: HeaderMap,
    body: Result<Bytes, BytesRejection>,
) -> Result<Response, ApiError> {
    let id = row_id(id)?;
    let b: MessageBody = optional_json_body(body)?;
    let e = Edit::Remove {
        id,
        message: b.message,
    };
    edit(&state, &actor, &headers, e).await
}

#[derive(Deserialize)]
struct MoveBody {
    position: usize,
    message: Option<String>,
}

async fn move_to(
    actor: Writes,
    State(state): State<AppState>,
    id: Result<Path<u32>, PathRejection>,
    headers: HeaderMap,
    body: Result<Json<MoveBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let id = row_id(id)?;
    let b = json_body(body)?;
    let e = Edit::Move {
        id,
        position: b.position,
        message: b.message,
    };
    edit(&state, &actor, &headers, e).await
}

#[derive(Deserialize)]
struct AdoptBody {
    index: usize,
    message: Option<String>,
}

async fn adopt(
    actor: Writes,
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<AdoptBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let b = json_body(body)?;
    let e = Edit::Adopt {
        index: b.index,
        message: b.message,
    };
    edit(&state, &actor, &headers, e).await
}

async fn to_yaml(
    actor: Writes,
    State(state): State<AppState>,
    id: Result<Path<u32>, PathRejection>,
    headers: HeaderMap,
    body: Result<Bytes, BytesRejection>,
) -> Result<Response, ApiError> {
    let id = row_id(id)?;
    let b: MessageBody = optional_json_body(body)?;
    let e = Edit::ToYaml {
        id,
        message: b.message,
    };
    edit(&state, &actor, &headers, e).await
}

#[derive(Debug, Deserialize)]
struct ShareBody {
    host: String,
    port: Option<u16>,
    #[serde(default)]
    insecure: bool,
}

impl ShareBody {
    fn request(self) -> ShareRequest {
        ShareRequest {
            host: self.host,
            port: self.port,
            insecure: self.insecure,
        }
    }
}

/// The share links of an enabled panel row that is a listener. A POST, so the
/// address and the links stay out of URLs; it changes nothing.
async fn share(
    _a: ReadsSecrets,
    State(state): State<AppState>,
    id: Result<Path<u32>, PathRejection>,
    body: Result<Json<ShareBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let id = row_id(id)?;
    let req = json_body(body)?.request();
    let shared = entries::share(state.hub(), ShareTarget::Row(id), &req).await?;
    Ok(no_store(Json(shared).into_response()))
}

#[derive(Debug, Deserialize)]
struct ShareCustomBody {
    /// The item's index in the YAML editor's text, as the list and Adopt
    /// number it.
    index: usize,
    #[serde(flatten)]
    share: ShareBody,
}

/// The share links of a listener written in the YAML editor.
async fn share_custom(
    _a: ReadsSecrets,
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<ShareCustomBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let body = json_body(body)?;
    let expected = if_match(&headers)?;
    let target = ShareTarget::Custom {
        index: body.index,
        expected,
    };
    let shared = entries::share(state.hub(), target, &body.share.request()).await?;
    Ok(no_store(Json(shared).into_response()))
}
