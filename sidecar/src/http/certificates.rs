//! `GET /api/v1/certificates` (spec 36): until when each certificate shoes
//! serves is valid, and why its last renewal failed. Read anew for each call.

use axum::Json;
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use super::apply_response::no_store;
use super::openapi::ErrorBody;
use super::{AppState, Reads};
use crate::certificates::CertificateList;
use crate::error::ApiError;

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new().routes(routes!(list))
}

#[utoipa::path(
    get,
    path = "/certificates",
    tag = "entries",
    responses(
        (status = 200, description = "Every certificate shoes has from its configuration: each certificate source, and what listeners name by PEM entry, path or text. File paths are in it, never what a file holds.", body = CertificateList),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["read"]))
)]
async fn list(_a: Reads, State(state): State<AppState>) -> Result<Response, ApiError> {
    let list = state
        .certificates
        .look(state.hub(), &state.supervisor)
        .await?;
    Ok(no_store(Json(list).into_response()))
}
