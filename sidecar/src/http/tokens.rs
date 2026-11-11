//! `/api/v1/tokens` (spec 30): API tokens, managed from a signed-in session
//! only; a token can't list, make or revoke tokens. A new token is in the
//! one response that creates it (`no-store`); the audit log names it, never
//! holds it.

use axum::Json;
use axum::extract::rejection::{JsonRejection, PathRejection};
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use utoipa::ToSchema;
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use super::apply_response::{bad_request, json_body, no_store};
use super::openapi::ErrorBody;
use super::{AppState, Session};
use crate::accounts;
use crate::error::ApiError;
use crate::tokens::{self, CreateError, Scope, TokenRow};

const MAX_BODY: usize = 4 << 10;

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(list, create))
        .routes(routes!(revoke))
        .layer(DefaultBodyLimit::max(MAX_BODY))
}

#[utoipa::path(
    get,
    path = "/tokens",
    tag = "tokens",
    responses(
        (status = 200, description = "Every token, never its text or hash", body = TokenList),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []))
)]
async fn list(_s: Session, State(state): State<AppState>) -> Result<Response, ApiError> {
    let tokens = tokens::list(&state.db).await?;
    Ok(no_store(Json(TokenList { tokens }).into_response()))
}

#[derive(Serialize, ToSchema)]
struct TokenList {
    tokens: Vec<TokenRow>,
}

/// A new token: `token` is in this answer only.
#[derive(Serialize, ToSchema)]
struct CreatedToken {
    token: String,
    row: TokenRow,
}

#[derive(Deserialize, utoipa::ToSchema)]
struct CreateTokenBody {
    name: String,
    scope: Scope,
}

#[utoipa::path(
    post,
    path = "/tokens",
    tag = "tokens",
    request_body = CreateTokenBody,
    responses(
        (status = 201, description = "The token, in this answer only", body = CreatedToken),
        (status = 409, description = "The name is in use", body = ErrorBody),
        (status = 422, description = "A bad name", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []))
)]
async fn create(
    session: Session,
    State(state): State<AppState>,
    body: Result<Json<CreateTokenBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let body = json_body(body)?;
    let now = accounts::now_secs();
    let (token, row) = match tokens::create(&state.db, &body.name, body.scope, now).await? {
        Ok(made) => made,
        Err(e @ CreateError::BadName(_)) => {
            return Err(ApiError::Unprocessable(json!({ "message": e.to_string() })));
        }
        Err(e @ CreateError::Duplicate) => {
            return Err(ApiError::Conflict(json!({ "message": e.to_string() })));
        }
    };
    let detail = format!("#{} {} ({})", row.id, row.name, row.scope.as_str());
    accounts::audit(&state.db, &session.username, "token_created", &detail, now).await?;
    let body = CreatedToken { token, row };
    Ok(no_store((StatusCode::CREATED, Json(body)).into_response()))
}

#[utoipa::path(
    delete,
    path = "/tokens/{id}",
    tag = "tokens",
    params(("id" = i64, Path, description = "The token")),
    responses(
        (status = 204, description = "Revoked"),
        (status = 404, description = "No such token", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []))
)]
async fn revoke(
    session: Session,
    State(state): State<AppState>,
    id: Result<Path<i64>, PathRejection>,
) -> Result<StatusCode, ApiError> {
    let Path(id) = id.map_err(bad_request)?;
    let name = tokens::revoke(&state.db, id)
        .await?
        .ok_or(ApiError::ApiNotFound)?;
    let detail = format!("#{id} {name}");
    accounts::audit(
        &state.db,
        &session.username,
        "token_revoked",
        &detail,
        accounts::now_secs(),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}
