//! `/api/v1/wireguard-clients`: the clients of WireGuard listeners (spec 32,
//! stage 2). The rules live in `service::clients`.
//!
//! Adding one is `POST` here (which applies nothing), then the entry it
//! answers with through `POST entries` or `PUT entries/{id}`. Removing one is
//! an edit of the entry. A client's config is in `POST entries/{id}/share`.
//! A server moving here with its clients is `POST import` first (stage 4).
//! No answer here holds a client's private key.

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::Value;
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use super::apply_response::{BODY_LIMIT, json_body, no_store};
use super::openapi::ErrorBody;
use super::{AppState, Reads, Writes};
use crate::error::ApiError;
use crate::service::clients::{self, ClientList, ImportedClient, Prepared};

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(list, prepare, rename))
        .routes(routes!(import))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

#[utoipa::path(
    get,
    path = "/wireguard-clients",
    tag = "entries",
    responses(
        (status = 200, description = "The clients of every WireGuard listener in the panel's rows and the YAML editor, with no secrets", body = ClientList),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["read"]))
)]
async fn list(_a: Reads, State(state): State<AppState>) -> Result<Response, ApiError> {
    let list = clients::list(state.hub()).await?;
    Ok(no_store(Json(list).into_response()))
}

#[derive(Deserialize, utoipa::ToSchema)]
struct NewClientBody {
    /// The WireGuard listener, as it is or is about to be.
    entry: Value,
    name: String,
    /// The client's own public key. Without it the hub makes the key pair,
    /// and can show the client's config.
    public_key: Option<String>,
}

#[utoipa::path(
    post,
    path = "/wireguard-clients",
    tag = "entries",
    request_body = NewClientBody,
    responses(
        (status = 200, description = "The listener with the new client, to add or replace as an entry. Nothing is applied yet. `no-store`.", body = Prepared),
        (status = 422, description = "Not a WireGuard listener, no free address, a bad name or key, or a name another client of the listener has", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn prepare(
    _a: Writes,
    State(state): State<AppState>,
    body: Result<Json<NewClientBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let b = json_body(body)?;
    let key = b.public_key.as_deref();
    let prepared = clients::prepare(state.hub(), b.entry, &b.name, key).await?;
    Ok(no_store(Json(prepared).into_response()))
}

#[derive(Deserialize, utoipa::ToSchema)]
struct RenameClientBody {
    public_key: String,
    name: String,
}

#[utoipa::path(
    put,
    path = "/wireguard-clients",
    tag = "entries",
    request_body = RenameClientBody,
    responses(
        (status = 204, description = "Renamed. The config doesn't change."),
        (status = 404, description = "No such client", body = ErrorBody),
        (status = 422, description = "A bad name, or one another client of the listener has", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn rename(
    actor: Writes,
    State(state): State<AppState>,
    body: Result<Json<RenameClientBody>, JsonRejection>,
) -> Result<StatusCode, ApiError> {
    let b = json_body(body)?;
    clients::rename(state.hub(), &actor.audit_name(), &b.public_key, &b.name).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, utoipa::ToSchema)]
struct ImportClientsBody {
    clients: Vec<ImportedClient>,
}

#[utoipa::path(
    post,
    path = "/wireguard-clients/import",
    tag = "entries",
    request_body = ImportClientsBody,
    responses(
        (status = 204, description = "The hub remembers the clients, for a listener about to be added with them as peers. One it already knows keeps its name. Nothing is applied."),
        (status = 422, description = "A bad name or key", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn import(
    _a: Writes,
    State(state): State<AppState>,
    body: Result<Json<ImportClientsBody>, JsonRejection>,
) -> Result<StatusCode, ApiError> {
    clients::import(state.hub(), json_body(body)?.clients).await?;
    Ok(StatusCode::NO_CONTENT)
}
