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
use axum::body::Bytes;
use axum::extract::rejection::{BytesRejection, JsonRejection, PathRejection};
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::Value;

use super::apply_response::{
    BODY_LIMIT, applied, bad_request, if_match, json_body, no_store, optional_json_body,
};
use super::openapi::{ErrorBody, InvalidBody, StaleBody};
use super::{AppState, Reads, ReadsSecrets, Writes};
use crate::error::ApiError;
use crate::panel_config::ApplyResult;
use crate::panel_config::CheckResult;
use crate::service::entries::EntryList;
use crate::service::entries::{self, Edit, ShareTarget};
use crate::service::reads;
use crate::share::ShareRequest;
use crate::share::Shared;
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(list, add))
        .routes(routes!(check))
        .routes(routes!(adopt))
        .routes(routes!(share_custom))
        .routes(routes!(replace, remove))
        .routes(routes!(move_to))
        .routes(routes!(to_yaml))
        .routes(routes!(share))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

/// Every entry; a read token gets each one's secrets masked.
#[utoipa::path(
    get,
    path = "/entries",
    tag = "entries",
    responses(
        (status = 200, description = "Every entry from the panel's rows, the YAML editor and main.yaml. A read token gets secrets masked. `ETag` is the live revision.", body = EntryList),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["read"]))
)]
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

#[derive(Deserialize, utoipa::ToSchema)]
struct EntryCheckBody {
    entry: Value,
    id: Option<u32>,
    /// With `id`, `false` checks the row turned off (the Disable review's impact).
    enabled: Option<bool>,
}

#[utoipa::path(
    post,
    path = "/entries/check",
    tag = "entries",
    request_body = EntryCheckBody,
    responses(
        (status = 200, description = "What shoes says about the entry beside the live ones", body = CheckResult),
        (status = 404, description = "No such row", body = ErrorBody),
        (status = 422, description = "Not an entry with a form", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn check(
    _a: ReadsSecrets,
    State(state): State<AppState>,
    body: Result<Json<EntryCheckBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let body = json_body(body)?;
    let result = entries::check(state.hub(), body.entry, body.id, body.enabled).await?;
    Ok(no_store(Json(result).into_response()))
}

#[derive(Deserialize, utoipa::ToSchema)]
struct AddBody {
    entry: Value,
    note: Option<String>,
    position: Option<usize>,
    message: Option<String>,
}

#[utoipa::path(
    post,
    path = "/entries",
    tag = "entries",
    request_body = AddBody, params(("If-Match" = String, Header, description = "The live revision, quoted: `\"12\"`; `\"0\"` for none")),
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

#[derive(Deserialize, utoipa::ToSchema)]
struct ReplaceBody {
    entry: Value,
    note: Option<String>,
    enabled: Option<bool>,
    message: Option<String>,
}

fn row_id(id: Result<Path<u32>, PathRejection>) -> Result<u32, ApiError> {
    id.map(|Path(id)| id).map_err(bad_request)
}

#[utoipa::path(
    put,
    path = "/entries/{id}",
    tag = "entries",
    request_body = ReplaceBody, params(("id" = u32, Path, description = "The panel row's id"), ("If-Match" = String, Header, description = "The live revision, quoted")),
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

#[derive(Deserialize, Default, utoipa::ToSchema)]
struct MessageBody {
    message: Option<String>,
}

#[utoipa::path(
    delete,
    path = "/entries/{id}",
    tag = "entries",
    request_body(content = Option<MessageBody>, description = "Optional"), params(("id" = u32, Path, description = "The panel row's id"), ("If-Match" = String, Header, description = "The live revision, quoted")),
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

#[derive(Deserialize, utoipa::ToSchema)]
struct MoveBody {
    position: usize,
    message: Option<String>,
}

#[utoipa::path(
    post,
    path = "/entries/{id}/move",
    tag = "entries",
    request_body = MoveBody, params(("id" = u32, Path, description = "The panel row's id"), ("If-Match" = String, Header, description = "The live revision, quoted")),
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

#[derive(Deserialize, utoipa::ToSchema)]
struct AdoptBody {
    index: usize,
    message: Option<String>,
}

#[utoipa::path(
    post,
    path = "/entries/adopt",
    tag = "entries",
    request_body = AdoptBody, params(("If-Match" = String, Header, description = "The live revision, quoted: `\"12\"`; `\"0\"` for none")),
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

#[utoipa::path(
    post,
    path = "/entries/{id}/to-yaml",
    tag = "entries",
    request_body(content = Option<MessageBody>, description = "Optional"), params(("id" = u32, Path, description = "The panel row's id"), ("If-Match" = String, Header, description = "The live revision, quoted")),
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

#[derive(Debug, Deserialize, utoipa::ToSchema)]
struct ShareBody {
    host: String,
    port: Option<u16>,
    #[serde(default)]
    insecure: bool,
    /// Only the config of this WireGuard client (its public key).
    client: Option<String>,
    /// What this user has on the listener (their id) instead of its own clients.
    user: Option<String>,
}

impl ShareBody {
    fn request(self) -> ShareRequest {
        ShareRequest {
            host: self.host,
            port: self.port,
            insecure: self.insecure,
            client: self.client,
        }
    }
}

/// The share links of an enabled panel row that is a listener. A POST, so the
/// address and the links stay out of URLs; it changes nothing.
#[utoipa::path(
    post,
    path = "/entries/{id}/share",
    tag = "entries",
    request_body = ShareBody, params(("id" = u32, Path, description = "The panel row's id")),
    responses(
        (status = 200, description = "Share links and client configs: credentials. Never logged; `no-store`.", body = Shared),
        (status = 404, description = "No such enabled row, or the row has no such client", body = ErrorBody),
        (status = 422, description = "Not a listener, or a bad host", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn share(
    _a: ReadsSecrets,
    State(state): State<AppState>,
    id: Result<Path<u32>, PathRejection>,
    body: Result<Json<ShareBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let id = row_id(id)?;
    let mut body = json_body(body)?;
    let target = match body.user.take() {
        Some(user) => ShareTarget::User { id, user },
        None => ShareTarget::Row(id),
    };
    let shared = entries::share(state.hub(), target, &body.request()).await?;
    Ok(no_store(Json(shared).into_response()))
}

#[derive(Debug, Deserialize, utoipa::ToSchema)]
struct ShareCustomBody {
    /// The item's index in the YAML editor's text, as the list and Adopt
    /// number it.
    index: usize,
    #[serde(flatten)]
    share: ShareBody,
}

/// The share links of a listener written in the YAML editor.
#[utoipa::path(
    post,
    path = "/entries/share",
    tag = "entries",
    request_body = ShareCustomBody, params(("If-Match" = String, Header, description = "The live revision, quoted: `\"12\"`; `\"0\"` for none")),
    responses(
        (status = 200, description = "Share links and client configs of a YAML editor listener: credentials. `no-store`.", body = Shared),
        (status = 404, description = "No such item", body = ErrorBody),
        (status = 412, description = "The text changed", body = StaleBody),
        (status = 422, description = "Not a listener, or a bad host", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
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
