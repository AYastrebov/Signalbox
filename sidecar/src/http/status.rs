//! `GET /api/v1/status`: sidecar version and instance id, shoes supervisor
//! state, capabilities.

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use serde::Serialize;

use super::openapi::ErrorBody;
use super::{AppState, Reads};
use crate::panel_config::ConfigStatus;
use crate::supervisor::ShoesStatus;

/// Capabilities the panel gates on.
const FEATURES: &[&str] = &[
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
    dirs: HubDirs,
}

#[utoipa::path(
    get,
    path = "/status",
    tag = "status",
    responses(
        (status = 200, description = "The hub, shoes and the live revision", body = HubStatus),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody)
    ),
    security(("session" = []), ("token" = ["read"]))
)]
pub(super) async fn status(_a: Reads, State(state): State<AppState>) -> Response {
    let body = HubStatus {
        admin_version: env!("CARGO_PKG_VERSION"),
        instance_id: state.instance_id.to_string(),
        mode: "hub",
        shoes: state.supervisor.status(),
        features: FEATURES,
        config: state.pipeline.status(),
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
