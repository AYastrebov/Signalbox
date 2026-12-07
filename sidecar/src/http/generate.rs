//! `POST /api/v1/generate/{kind}`: keys and IDs for the forms.
//!
//! Needs a session and passes the router-wide same-origin guard. Nothing it
//! returns is logged or audited, and responses are `no-store`. `acme-terms`
//! isn't a shoes generator: it reads an ACME directory's terms URL
//! (`acme_terms.rs`).

use axum::Json;
use axum::body::Bytes;
use axum::extract::rejection::{BytesRejection, PathRejection};
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderValue, header};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use super::apply_response::{BODY_LIMIT, no_store, optional_json_body};
use super::openapi::ErrorBody;
use super::{AppState, ReadsSecrets};
use crate::acme_terms::AcmeTermsError;
use crate::error::ApiError;
use crate::generate::Generated;
use crate::generate::{GenerateError, GenerateRequest, generate_with};
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(run))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        // Every response, errors included, so no cache keeps a key or a reply.
        // (A 401 or 403 from the same-origin guard outside this router isn't
        // covered here; it carries no key.)
        .layer(middleware::map_response(|mut res: Response| async move {
            res.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            res
        }))
}

/// Every option any kind takes; each kind reads what it needs.
#[derive(Debug, Default, Deserialize, utoipa::ToSchema)]
struct GenerateOptions {
    private_key: Option<String>,
    cipher: Option<String>,
    auth: Option<Vec<String>>,
    mode: Option<String>,
    rtt: Option<String>,
    lifetime: Option<String>,
    directory_url: Option<String>,
    /// `amnezia-params`: `2.0` (the default) or `3.1`.
    version: Option<String>,
}

#[utoipa::path(
    post,
    path = "/generate/{kind}",
    tag = "generate",
    request_body(content = Option<GenerateOptions>, description = "What the kind needs"), params(("kind" = String, Path, description = "reality-keypair, reality-public-key, reality-mldsa65-keypair, ss2022-password, uuid, vless-encryption, wireguard-keypair, wireguard-public-key, short-id, amnezia-params, acme-terms")),
    responses(
        (status = 200, description = "What the generator made (`acme-terms`: `{terms_of_service}`). `no-store`, never logged.", body = Generated),
        (status = 404, description = "No such generator", body = ErrorBody),
        (status = 422, description = "A bad option", body = ErrorBody),
        (status = 502, description = "shoes or the ACME directory failed", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["admin"]))
)]
async fn run(
    _a: ReadsSecrets,
    State(state): State<AppState>,
    kind: Result<Path<String>, PathRejection>,
    body: Result<Bytes, BytesRejection>,
) -> Result<Response, ApiError> {
    let Path(kind) = kind.map_err(|_| ApiError::ApiNotFound)?;
    let opts: GenerateOptions = optional_json_body(body)?;
    if kind == "acme-terms" {
        let url = opts.directory_url.unwrap_or_default();
        return match state.acme.terms(&url).await {
            Ok(terms) => Ok(no_store(
                Json(json!({ "terms_of_service": terms })).into_response(),
            )),
            Err(AcmeTermsError::Invalid(m)) => {
                Err(ApiError::Unprocessable(json!({ "message": m })))
            }
            Err(AcmeTermsError::Upstream(m)) => Err(ApiError::Upstream(m)),
        };
    }
    let req = match kind.as_str() {
        "reality-keypair" => GenerateRequest::RealityKeypair,
        "reality-public-key" => GenerateRequest::RealityPublicKey {
            private_key: opts.private_key.unwrap_or_default(),
        },
        "reality-mldsa65-keypair" => GenerateRequest::MlDsa65Keypair,
        "ss2022-password" => GenerateRequest::Ss2022Password {
            cipher: opts.cipher.unwrap_or_default(),
        },
        "uuid" => GenerateRequest::Uuid,
        "vless-encryption" => GenerateRequest::VlessEncryption {
            // shoes' own defaults when left out.
            auth: opts.auth.unwrap_or_default(),
            mode: opts.mode.unwrap_or_else(|| "native".into()),
            rtt: opts.rtt.unwrap_or_else(|| "0rtt".into()),
            lifetime: opts.lifetime.unwrap_or_else(|| "600s".into()),
        },
        "wireguard-keypair" => GenerateRequest::WireguardKeypair,
        "wireguard-public-key" => GenerateRequest::WireguardPublicKey {
            private_key: opts.private_key.unwrap_or_default(),
        },
        "short-id" => GenerateRequest::ShortId,
        "amnezia-params" => GenerateRequest::AmneziaParams {
            version: opts.version.unwrap_or_else(|| "2.0".into()),
        },
        _ => return Err(ApiError::ApiNotFound),
    };
    match generate_with(&state.config.shoes_bin, req, state.generate_timeout).await {
        Ok(generated) => Ok(no_store(Json(generated).into_response())),
        Err(GenerateError::Invalid(m)) => Err(ApiError::Unprocessable(json!({ "message": m }))),
        Err(GenerateError::Shoes(m)) => Err(ApiError::Upstream(m)),
        Err(GenerateError::Timeout) => Err(ApiError::Upstream(
            "shoes did not answer in time".to_string(),
        )),
    }
}
