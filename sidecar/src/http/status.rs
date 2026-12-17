//! `GET /api/v1/status`: sidecar version and instance id, shoes supervisor
//! state, capabilities.

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use serde::Serialize;

use super::openapi::ErrorBody;
use super::{AppState, Reads};
use crate::certificates::CertificateSummary;
use crate::panel_config::ConfigStatus;
use crate::service::apply::scrub;
use crate::supervisor::ShoesStatus;

/// Capabilities the panel gates on.
pub(super) const FEATURES: &[&str] = &[
    "controller-proxy",
    "config-apply",
    "forms-listeners",
    "forms-adopt",
    "forms-server-all",
    "forms-exits",
    "forms-routing",
    "forms-certificates",
    "forms-global",
    "share-links",
    "wireguard-clients",
    "users",
    "user-usage",
    "user-limits",
    "user-paths",
    "api-tokens",
    "mcp",
    "certificate-status",
    "log-level",
    "recent-logs",
];

/// The hub's directories, for the forms' defaults (an ACME `state_dir`,
/// the selection cache) and for showing where a relative path resolves.
#[derive(Serialize, utoipa::ToSchema)]
struct HubDirs {
    config: String,
    data: String,
}

#[derive(Serialize, utoipa::ToSchema)]
struct HubStatus {
    admin_version: &'static str,
    /// Changes on every `serve` start; with `admin_version` it lets an open
    /// tab tell a restart from an upgrade.
    instance_id: String,
    mode: &'static str,
    shoes: ShoesStatus,
    features: &'static [&'static str],
    config: ConfigStatus,
    /// The certificates that expired or will soon, as last looked at; `null`
    /// until the hub has looked.
    #[schema(required = true)]
    certificates: Option<CertificateSummary>,
    dirs: HubDirs,
}

#[utoipa::path(
    get,
    path = "/status",
    tag = "status",
    responses(
        (status = 200, description = "The hub, shoes and the live revision. A read-only token gets none of shoes' own messages: `last_error` and `last_exit.message` are `null`.", body = HubStatus),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["read"]))
)]
pub(super) async fn status(a: Reads, State(state): State<AppState>) -> Response {
    let mut shoes = state.supervisor.status();
    let secret = &state.config.controller_secret;
    let said = shoes.last_exit.as_mut().map(|e| &mut e.message);
    for text in [Some(&mut shoes.last_error), said].into_iter().flatten() {
        *text = text.take().map(|t| scrub(&t, secret));
    }
    let mut certificates = state.certificates.summary();
    if !a.sees_secrets() {
        // shoes quotes values in its messages, and one mistyped in a file by
        // hand isn't a secret the hub knows to scrub.
        shoes.last_error = None;
        if let Some(exit) = shoes.last_exit.as_mut() {
            exit.message = None;
        }
        if let Some(worst) = certificates.as_mut().and_then(|c| c.worst.as_mut()) {
            worst.reason = None;
        }
    }
    let body = HubStatus {
        admin_version: env!("CARGO_PKG_VERSION"),
        instance_id: state.instance_id.to_string(),
        mode: "hub",
        shoes,
        features: FEATURES,
        config: state.pipeline.status(),
        certificates,
        dirs: HubDirs {
            config: state.config.config_dir.display().to_string(),
            data: state.config.data_dir.display().to_string(),
        },
    };
    let mut res = Json(body).into_response();
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}
