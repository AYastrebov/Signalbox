//! `/api/v1/users*`: the people who use the proxy (spec 31). The rules live
//! in `service::users`.
//!
//! A change answers once it is stored; the list's `apply` says whether shoes
//! runs it. Sharing a listener with them, `POST entries/{id}/users`, is an
//! entry edit and answers like one. A user's link or config is in
//! `POST entries/{id}/share`, with `user`. No answer here holds a secret.

use axum::Json;
use axum::extract::rejection::{JsonRejection, PathRejection, QueryRejection};
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use super::apply_response::{BODY_LIMIT, applied, bad_request, if_match, json_body, no_store};
use super::openapi::{ErrorBody, InvalidBody, StaleBody};
use super::{AppState, Reads, Writes};
use crate::error::ApiError;
use crate::panel_config::ApplyResult;
use crate::panel_config::managed::UserPorts;
use crate::service::usage::{self as service_usage, Usage};
use crate::service::users::{
    self, BulkChange, BulkResult, Details, QuotaLimit, Sharing, UserList, UserRow,
};
use crate::usage::Span;

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(list, add))
        .routes(routes!(update, remove))
        .routes(routes!(rotate))
        .routes(routes!(change_all))
        .routes(routes!(set_shared))
        .routes(routes!(usage))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

#[utoipa::path(
    get,
    path = "/users",
    tag = "users",
    responses(
        (status = 200, description = "Every user and shared listener, with no secrets", body = UserList),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["read"]))
)]
async fn list(_a: Reads, State(state): State<AppState>) -> Result<Response, ApiError> {
    let list = users::list(state.hub()).await?;
    Ok(no_store(Json(list).into_response()))
}

fn yes() -> bool {
    true
}

#[derive(Deserialize, utoipa::ToSchema)]
struct UserBody {
    /// Unique, up to 64 characters.
    name: String,
    #[serde(default)]
    note: String,
    /// `false` turns them off until this is `true`, whatever else they are
    /// off for. Someone whose quota is used up stays off with `true` too.
    #[serde(default = "yes")]
    enabled: bool,
    /// Unix seconds; without it they don't expire.
    expires_at: Option<i64>,
    /// The shared listeners (panel rows) they may use; without it every one,
    /// later ones too.
    access: Option<Vec<u32>>,
    /// Without it, no limit. Changing it keeps what is used of it.
    quota: Option<QuotaLimit>,
}

impl From<UserBody> for Details {
    fn from(b: UserBody) -> Self {
        Details {
            name: b.name,
            note: b.note,
            enabled: b.enabled,
            expires_at: b.expires_at,
            access: b.access,
            quota: b.quota,
        }
    }
}

#[utoipa::path(
    post,
    path = "/users",
    tag = "users",
    request_body = UserBody,
    responses(
        (status = 201, description = "Added. shoes reloads in a few seconds.", body = UserRow),
        (status = 422, description = "A bad or taken name, an expiry that has passed, a bad quota, or a listener that isn't shared", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn add(
    actor: Writes,
    State(state): State<AppState>,
    body: Result<Json<UserBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let details = json_body(body)?.into();
    let user = users::add(state.hub(), &actor.audit_name(), details).await?;
    Ok(no_store((StatusCode::CREATED, Json(user)).into_response()))
}

fn user_id(id: Result<Path<String>, PathRejection>) -> Result<String, ApiError> {
    id.map(|Path(id)| id).map_err(bad_request)
}

#[utoipa::path(
    put,
    path = "/users/{id}",
    tag = "users",
    request_body = UserBody, params(("id" = String, Path, description = "The user")),
    responses(
        (status = 200, description = "Changed to this. Taking access away takes effect at once.", body = UserRow),
        (status = 404, description = "No such user", body = ErrorBody),
        (status = 422, description = "A bad or taken name, an expiry that has passed, a bad quota, or a listener that isn't shared", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn update(
    actor: Writes,
    State(state): State<AppState>,
    id: Result<Path<String>, PathRejection>,
    body: Result<Json<UserBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let id = user_id(id)?;
    let details = json_body(body)?.into();
    let user = users::update(state.hub(), &actor.audit_name(), &id, details).await?;
    Ok(no_store(Json(user).into_response()))
}

#[utoipa::path(
    delete,
    path = "/users/{id}",
    tag = "users",
    params(("id" = String, Path, description = "The user")),
    responses(
        (status = 204, description = "Deleted. Their access ends at once, and no restored revision brings it back."),
        (status = 404, description = "No such user", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn remove(
    actor: Writes,
    State(state): State<AppState>,
    id: Result<Path<String>, PathRejection>,
) -> Result<StatusCode, ApiError> {
    users::delete(state.hub(), &actor.audit_name(), &user_id(id)?).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/users/{id}/rotate",
    tag = "users",
    params(("id" = String, Path, description = "The user")),
    responses(
        (status = 200, description = "New keys and passwords on every listener; the old ones stop working at once", body = UserRow),
        (status = 404, description = "No such user", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn rotate(
    actor: Writes,
    State(state): State<AppState>,
    id: Result<Path<String>, PathRejection>,
) -> Result<Response, ApiError> {
    let user = users::rotate(state.hub(), &actor.audit_name(), &user_id(id)?).await?;
    Ok(no_store(Json(user).into_response()))
}

#[derive(Deserialize, utoipa::ToSchema)]
struct BulkBody {
    /// The users' ids.
    users: Vec<String>,
    change: BulkChange,
}

/// Does one thing to several users, or to none of them.
#[utoipa::path(
    post,
    path = "/users/bulk",
    tag = "users",
    request_body = BulkBody,
    responses(
        (status = 200, description = "Done. Who is deleted loses access at once.", body = BulkResult),
        (status = 404, description = "One of them isn't a user", body = ErrorBody),
        (status = 422, description = "A bad number of days or bytes", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn change_all(
    actor: Writes,
    State(state): State<AppState>,
    body: Result<Json<BulkBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let b = json_body(body)?;
    let done = users::change_all(state.hub(), &actor.audit_name(), &b.users, b.change).await?;
    Ok(no_store(Json(done).into_response()))
}

#[derive(Deserialize, utoipa::ToSchema)]
struct SharingBody {
    /// Whether the listener is shared with users.
    shared: bool,
    /// A WireGuard listener's clients (their public keys) to make users of, with the keys they have.
    #[serde(default)]
    clients: Vec<String>,
    /// The ports for users' copies of any other listener. Without it, the ones it has; a listener that has none, and one WebSocket for its only way in, gives each user a path of that.
    ports: Option<UserPorts>,
    /// Also set `reload_grace_secs` to a day, if it isn't set.
    #[serde(default)]
    reload_grace: bool,
}

/// Shares a listener with users, or stops. Users are peers of a WireGuard
/// listener. Of any other each gets a copy, on a port of their own, or a
/// secret path of its WebSocket, on the port it has.
#[utoipa::path(
    post,
    path = "/entries/{id}/users",
    tag = "users",
    request_body = SharingBody, params(("id" = u32, Path, description = "The panel row's id"), ("If-Match" = String, Header, description = "The live revision, quoted")),
    responses(
        (status = 200, description = "Applied, or unchanged", body = ApplyResult),
        (status = 202, description = "Not confirmed by shoes in time", body = ApplyResult),
        (status = 404, description = "No such row or client", body = ErrorBody),
        (status = 409, description = "Rejected by shoes or by its check, and rolled back", body = ApplyResult),
        (status = 412, description = "Not based on the live revision", body = StaleBody),
        (status = 422, description = "Not a listener that can be shared, bad ports, or the desired state doesn't check", body = InvalidBody),
        (status = 423, description = "panel.shoes.yaml was changed outside the panel", body = ErrorBody),
        (status = 428, description = "If-Match is missing", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn set_shared(
    actor: Writes,
    State(state): State<AppState>,
    id: Result<Path<u32>, PathRejection>,
    headers: HeaderMap,
    body: Result<Json<SharingBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Path(id) = id.map_err(bad_request)?;
    let b = json_body(body)?;
    let expected = if_match(&headers)?;
    let sharing = Sharing {
        shared: b.shared,
        clients: b.clients,
        ports: b.ports,
        reload_grace: b.reload_grace,
    };
    let res = users::set_shared(state.hub(), &actor.audit_name(), expected, id, sharing).await?;
    Ok(applied(res))
}

#[derive(Deserialize, utoipa::IntoParams)]
struct UsageQuery {
    /// When to begin, in Unix seconds.
    from: i64,
    /// How long a point is, in seconds: a multiple of 60. Usage is kept by the
    /// hour for a year, and by the minute, which any other multiple than of
    /// 3600 needs, for a week.
    step: u32,
    /// How many points (1 to 400).
    points: u32,
    /// One user's alone.
    user: Option<String>,
}

/// What users moved, from when the hub began to count it.
#[utoipa::path(
    get,
    path = "/usage",
    tag = "users",
    params(UsageQuery),
    responses(
        (status = 200, description = "What each user moved in that time, by point and by listener", body = Usage),
        (status = 404, description = "No such user", body = ErrorBody),
        (status = 422, description = "A bad time, step or number of points", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["read"]))
)]
async fn usage(
    _a: Reads,
    State(state): State<AppState>,
    q: Result<Query<UsageQuery>, QueryRejection>,
) -> Result<Response, ApiError> {
    let Query(q) = q.map_err(bad_request)?;
    let span = Span {
        from: q.from,
        step: q.step,
        points: q.points,
    };
    let usage = service_usage::read(state.hub(), &state.uncounted, span, q.user).await?;
    Ok(no_store(Json(usage).into_response()))
}
