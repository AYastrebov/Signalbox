use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};

#[derive(Debug)]
pub enum ApiError {
    /// No valid session: `Not signed in`.
    Unauthorized,
    /// Credentials were checked and are wrong (401 with a specific message).
    WrongCredentials(String),
    Forbidden(String),
    /// Empty-body 404: outside the panel path and for missing static files.
    NotFound,
    /// JSON 404 for the API namespace: `{"message":"Not found"}`.
    ApiNotFound,
    /// Sign-in attempts; the seconds until the next one counts.
    TooManyRequests(u64),
    /// 401 with `WWW-Authenticate: Bearer`: an `Authorization` header that
    /// names no token of this hub (spec 30).
    BadToken(String),
    /// 429 with `Retry-After` (seconds): too many failed tokens from one IP.
    Throttled(u64),
    BadRequest(String),
    Upstream(String),
    /// 504 `{message}`: the upstream did not answer in time.
    GatewayTimeout(String),
    /// 409 with a caller-built JSON body (an `ApplyResult`, `{message}`).
    Conflict(serde_json::Value),
    /// 412 with a JSON body.
    PreconditionFailed(serde_json::Value),
    /// 422 with a JSON body (`{message, problems}`).
    Unprocessable(serde_json::Value),
    /// 423 `{message}`.
    Locked(String),
    /// 428 `{message}`.
    PreconditionRequired(String),
    /// 413 `{message}`.
    PayloadTooLarge,
    Internal(anyhow::Error),
}

impl From<anyhow::Error> for ApiError {
    fn from(e: anyhow::Error) -> Self {
        ApiError::Internal(e)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, message) = match self {
            ApiError::Conflict(v) => return (StatusCode::CONFLICT, Json(v)).into_response(),
            ApiError::PreconditionFailed(v) => {
                return (StatusCode::PRECONDITION_FAILED, Json(v)).into_response();
            }
            ApiError::Unprocessable(v) => {
                return (StatusCode::UNPROCESSABLE_ENTITY, Json(v)).into_response();
            }
            ApiError::Locked(m) => (StatusCode::LOCKED, m),
            ApiError::PreconditionRequired(m) => (StatusCode::PRECONDITION_REQUIRED, m),
            ApiError::PayloadTooLarge => (
                StatusCode::PAYLOAD_TOO_LARGE,
                "Request body too large".to_string(),
            ),
            ApiError::Unauthorized => (StatusCode::UNAUTHORIZED, "Not signed in".to_string()),
            ApiError::WrongCredentials(m) => (StatusCode::UNAUTHORIZED, m),
            ApiError::Forbidden(m) => (StatusCode::FORBIDDEN, m),
            ApiError::NotFound => return StatusCode::NOT_FOUND.into_response(),
            ApiError::BadToken(m) => {
                return (
                    StatusCode::UNAUTHORIZED,
                    [(axum::http::header::WWW_AUTHENTICATE, "Bearer")],
                    Json(serde_json::json!({ "message": m })),
                )
                    .into_response();
            }
            ApiError::Throttled(secs) => {
                return (
                    StatusCode::TOO_MANY_REQUESTS,
                    [(axum::http::header::RETRY_AFTER, secs.to_string())],
                    Json(
                        serde_json::json!({ "message": "Too many failed tokens, try again later" }),
                    ),
                )
                    .into_response();
            }
            ApiError::ApiNotFound => (StatusCode::NOT_FOUND, "Not found".to_string()),
            ApiError::TooManyRequests(secs) => {
                let minutes = secs.div_ceil(60).max(1);
                let s = if minutes == 1 { "" } else { "s" };
                let message = format!("Too many attempts, try again in {minutes} minute{s}");
                return (
                    StatusCode::TOO_MANY_REQUESTS,
                    [(axum::http::header::RETRY_AFTER, secs.to_string())],
                    Json(serde_json::json!({ "message": message })),
                )
                    .into_response();
            }
            ApiError::BadRequest(m) => (StatusCode::BAD_REQUEST, m),
            ApiError::Upstream(m) => (StatusCode::BAD_GATEWAY, m),
            ApiError::GatewayTimeout(m) => (StatusCode::GATEWAY_TIMEOUT, m),
            ApiError::Internal(e) => {
                eprintln!("internal error: {e:#}");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Internal error".to_string(),
                )
            }
        };
        (status, Json(serde_json::json!({ "message": message }))).into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;

    async fn parts(e: ApiError) -> (StatusCode, String) {
        let r = e.into_response();
        let s = r.status();
        let b = to_bytes(r.into_body(), 4096).await.unwrap();
        (s, String::from_utf8(b.to_vec()).unwrap())
    }

    #[tokio::test]
    async fn statuses_and_bodies() {
        assert_eq!(
            parts(ApiError::Unauthorized).await,
            (
                StatusCode::UNAUTHORIZED,
                r#"{"message":"Not signed in"}"#.into()
            )
        );
        assert_eq!(
            parts(ApiError::WrongCredentials("w".into())).await,
            (StatusCode::UNAUTHORIZED, r#"{"message":"w"}"#.into())
        );
        assert_eq!(
            parts(ApiError::Forbidden("x".into())).await,
            (StatusCode::FORBIDDEN, r#"{"message":"x"}"#.into())
        );
        assert_eq!(
            parts(ApiError::NotFound).await,
            (StatusCode::NOT_FOUND, String::new())
        );
        assert_eq!(
            parts(ApiError::ApiNotFound).await,
            (StatusCode::NOT_FOUND, r#"{"message":"Not found"}"#.into())
        );
        let (s, b) = parts(ApiError::TooManyRequests(61)).await;
        assert_eq!(s, 429);
        assert_eq!(
            b,
            r#"{"message":"Too many attempts, try again in 2 minutes"}"#
        );
        assert_eq!(parts(ApiError::BadRequest("b".into())).await.0, 400);
        let (s, b) = parts(ApiError::Conflict(serde_json::json!({"a": 1}))).await;
        assert_eq!((s.as_u16(), b.as_str()), (409, r#"{"a":1}"#));
        assert_eq!(
            parts(ApiError::PreconditionFailed(serde_json::json!({})))
                .await
                .0,
            412
        );
        assert_eq!(
            parts(ApiError::Unprocessable(serde_json::json!({})))
                .await
                .0,
            422
        );
        assert_eq!(parts(ApiError::Locked("l".into())).await.0, 423);
        assert_eq!(
            parts(ApiError::PreconditionRequired("p".into())).await.0,
            428
        );
        assert_eq!(parts(ApiError::PayloadTooLarge).await.0, 413);
        assert_eq!(parts(ApiError::Upstream("u".into())).await.0, 502);
        assert_eq!(
            parts(ApiError::GatewayTimeout("t".into())).await,
            (StatusCode::GATEWAY_TIMEOUT, r#"{"message":"t"}"#.into())
        );
        assert_eq!(
            parts(ApiError::Internal(anyhow::anyhow!("boom"))).await.0,
            500
        );
    }
}
