//! `/api/v1/tokens` (spec 30): API tokens, managed from a signed-in session
//! only; a token can't list, make or revoke tokens. A new token is in the
//! one response that creates it (`no-store`); the audit log names it, never
//! holds it.

use axum::Json;
use axum::Router;
use axum::extract::rejection::{JsonRejection, PathRejection};
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get};
use serde::Deserialize;
use serde_json::json;

use super::apply_response::{bad_request, json_body, no_store};
use super::{AppState, Session};
use crate::accounts;
use crate::error::ApiError;
use crate::tokens::{self, CreateError, Scope};

const MAX_BODY: usize = 4 << 10;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/tokens", get(list).post(create))
        .route("/tokens/{id}", delete(revoke))
        .layer(DefaultBodyLimit::max(MAX_BODY))
}

async fn list(_s: Session, State(state): State<AppState>) -> Result<Response, ApiError> {
    let rows = tokens::list(&state.db).await?;
    Ok(no_store(Json(json!({ "tokens": rows })).into_response()))
}

#[derive(Deserialize)]
struct CreateBody {
    name: String,
    scope: Scope,
}

async fn create(
    session: Session,
    State(state): State<AppState>,
    body: Result<Json<CreateBody>, JsonRejection>,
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
    let body = json!({ "token": token, "row": row });
    Ok(no_store((StatusCode::CREATED, Json(body)).into_response()))
}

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
