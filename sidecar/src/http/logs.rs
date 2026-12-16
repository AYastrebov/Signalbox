//! `GET /api/v1/logs/recent` (spec 36): what shoes wrote before the panel's
//! Logs page was opened. Its controller streams only what comes next.

use axum::Json;
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use utoipa::ToSchema;
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use super::apply_response::no_store;
use super::openapi::ErrorBody;
use super::{AppState, ReadsSecrets};
use crate::service::apply::scrub;
use crate::shoes_output::RecentLine;

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new().routes(routes!(recent))
}

#[derive(Serialize, ToSchema)]
struct RecentLogs {
    /// Oldest first.
    lines: Vec<RecentLine>,
}

#[utoipa::path(
    get,
    path = "/logs/recent",
    tag = "status",
    responses(
        (status = 200, description = "The last lines shoes wrote, 1,000 or 1 MB at most, and where it started. They're gone once the hub restarts.", body = RecentLogs),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody),
        (status = 403, description = "A read-only token: shoes quotes values from its configuration, secrets included", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn recent(_a: ReadsSecrets, State(state): State<AppState>) -> Response {
    let mut lines = state.supervisor.recent();
    for line in &mut lines {
        line.message = scrub(&line.message, &state.config.controller_secret);
    }
    no_store(Json(RecentLogs { lines }).into_response())
}
