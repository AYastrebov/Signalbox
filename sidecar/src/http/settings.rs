//! `/api/v1/settings/mcp` (spec 30): the MCP server's switch, from a signed-in
//! session only. Audited `mcp_enabled` / `mcp_disabled`.
//!
//! `/api/v1/settings/log-level` (spec 36): how much shoes logs. Audited
//! `log_level`, with the level.

use axum::Json;
use axum::extract::State;
use axum::extract::rejection::JsonRejection;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use super::apply_response::{json_body, no_store};
use super::openapi::ErrorBody;
use super::{AppState, Reads, Session, Writes};
use crate::error::ApiError;
use crate::log_level::{LogLevel, LogLevelSetting};
use crate::{accounts, log_level, settings};

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(get_mcp, put_mcp))
        .routes(routes!(get_log_level, put_log_level))
}

/// The MCP server's switch, and where it answers.
#[derive(Serialize, ToSchema)]
struct McpSetting {
    enabled: bool,
    /// The endpoint's path on this hub: `/<panel_path>/mcp`.
    path: String,
}

#[derive(Deserialize, ToSchema)]
struct McpSwitch {
    enabled: bool,
}

async fn current(state: &AppState) -> Result<McpSetting, ApiError> {
    Ok(McpSetting {
        enabled: settings::mcp_enabled(&state.db).await?,
        path: format!("/{}/mcp", state.config.panel_path),
    })
}

#[utoipa::path(
    get,
    path = "/settings/mcp",
    tag = "tokens",
    responses(
        (status = 200, description = "Whether MCP answers, and where", body = McpSetting),
        (status = 401, description = "Not signed in", body = ErrorBody),
        (status = 403, description = "A token, not a session", body = ErrorBody)
    ),
    security(("session" = []))
)]
async fn get_mcp(_s: Session, State(state): State<AppState>) -> Result<Response, ApiError> {
    Ok(no_store(Json(current(&state).await?).into_response()))
}

#[utoipa::path(
    put,
    path = "/settings/mcp",
    tag = "tokens",
    request_body = McpSwitch,
    responses(
        (status = 200, description = "Switched; takes effect on the next request", body = McpSetting),
        (status = 401, description = "Not signed in", body = ErrorBody),
        (status = 403, description = "A token, not a session", body = ErrorBody)
    ),
    security(("session" = []))
)]
async fn put_mcp(
    session: Session,
    State(state): State<AppState>,
    body: Result<Json<McpSwitch>, JsonRejection>,
) -> Result<Response, ApiError> {
    let body = json_body(body)?;
    settings::set_mcp_enabled(&state.db, body.enabled).await?;
    let action = if body.enabled {
        "mcp_enabled"
    } else {
        "mcp_disabled"
    };
    accounts::audit(
        &state.db,
        &session.username,
        action,
        "",
        accounts::now_secs(),
    )
    .await?;
    Ok(no_store(Json(current(&state).await?).into_response()))
}

#[derive(Deserialize, ToSchema)]
struct LogLevelChoice {
    level: LogLevel,
}

#[utoipa::path(
    get,
    path = "/settings/log-level",
    tag = "status",
    responses(
        (status = 200, description = "How much shoes logs, and where that comes from", body = LogLevelSetting),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["read"]))
)]
async fn get_log_level(_a: Reads, State(state): State<AppState>) -> Result<Response, ApiError> {
    let setting = log_level::current(&state.db, &state.controller()).await?;
    Ok(no_store(Json(setting).into_response()))
}

#[utoipa::path(
    put,
    path = "/settings/log-level",
    tag = "status",
    request_body = LogLevelChoice,
    responses(
        (status = 200, description = "Changed at once, without ending a connection, unless `pending` says it waits for shoes' next start", body = LogLevelSetting),
        (status = 400, description = "Not a level a released shoes has messages of", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody),
        (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn put_log_level(
    actor: Writes,
    State(state): State<AppState>,
    body: Result<Json<LogLevelChoice>, JsonRejection>,
) -> Result<Response, ApiError> {
    let LogLevelChoice { level } = json_body(body)?;
    let controller = state.controller();
    log_level::set(&state.db, &state.supervisor, &controller, level).await?;
    accounts::audit(
        &state.db,
        &actor.audit_name(),
        "log_level",
        level.name(),
        accounts::now_secs(),
    )
    .await?;
    let setting = log_level::current(&state.db, &controller).await?;
    Ok(no_store(Json(setting).into_response()))
}
